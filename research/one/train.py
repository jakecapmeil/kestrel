"""Cross-fit a target-blind residual network on top of the frozen curve encoders.
python3 -B research/one/train.py <private run dir>
"""
import json
import sys
from pathlib import Path
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import torch
from torch import nn

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent/'curve'))
from curve import log_time

torch.set_num_threads(1)
SEEDS = (0,1,2)
DROP = {'full':[], 'no-volume':range(18,22), 'no-efforts':range(11,18), 'no-load':range(22,26), 'no-demand':[11,12,14,15,16]}
SCALE = torch.tensor([.12,0.,0.,1.6])


def batch(rows):
    t = lambda key: torch.tensor([r[key] for r in rows],dtype=torch.float64)
    return (t('features'), t('gate')[:,None], t('z'), t('m').log(), t('sec').log()-t('offset'))


def train(rows, seed, variant):
    torch.manual_seed(seed)
    X,gate,z,d,y = batch(rows)
    X[:,DROP[variant]] = 0
    net = nn.Sequential(nn.Linear(26,24),nn.Tanh(),nn.Linear(24,2),nn.Tanh())
    nn.init.zeros_(net[2].weight)
    nn.init.zeros_(net[2].bias)
    opt = torch.optim.AdamW(net.parameters(), lr=.009, weight_decay=.04)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt,180)
    for _ in range(180):
        i = torch.randint(len(rows),(384,))
        update = gate[i] * net(X[i])
        state = z[i] + update[:,[0,0,0,1]]*SCALE
        pred = log_time('omni4',d[i],state)[0]
        # Smooth absolute log loss. A weak penalty shrinks uncertain changes to zero.
        loss = ((pred-y[i]).square()+.012**2).sqrt().mean() + .004*update.square().mean()
        opt.zero_grad()
        loss.backward()
        opt.step()
        sched.step()
    return net.eval()


@torch.no_grad()
def predict(nets,rows,variant):
    X,gate,z,d,_ = batch(rows)
    X[:,DROP[variant]] = 0
    update = gate*torch.stack([net(X) for net in nets]).mean(0)
    state = z+update[:,[0,0,0,1]]*SCALE
    return (log_time('omni4',d,state)[0] + torch.tensor([r['offset'] for r in rows])).exp().numpy()


def save(nets,path):
    heads = [[{'w':l.weight.detach().numpy().round(8).tolist(),'b':l.bias.detach().numpy().round(8).tolist()}
              for l in (n[0],n[2])] for n in nets]
    path.write_text(json.dumps(heads,separators=(',',':')))


def fit_job(job):
    root,fold,variant,masked = job
    survey = json.loads((root/'design.states').read_text())
    pilot = json.loads((root/'pilot.states').read_text())
    tr = [r for r in pilot if r['fold']!=fold and r['variant']=='all']
    te = [r for r in pilot if r['fold']==fold]
    assert not {r['id'] for r in tr} & {r['id'] for r in te}
    # Each target appears under four correlated masks. Training is balanced across the two sources.
    sample = survey + tr + tr
    if masked:
        sample = survey * 3 + tr * 2 + [r for r in pilot if r['fold']!=fold]
    nets = [train(sample,seed,variant) for seed in SEEDS]
    if masked:
        root = root/'masked'
    if fold==-1:
        save(nets,root/'heads.json')
        return
    if variant=='full':
        save(nets,root/f'heads-{fold}.json')
    p = predict(nets,te,variant)
    assert np.isfinite(p).all()
    np.save(root/f'{variant}-{fold}.npy',p)
    print(variant,fold,len(te),flush=True)


if __name__=='__main__':
    root = Path(sys.argv[1])
    masked = '--masked' in sys.argv
    if masked: (root/'masked').mkdir(exist_ok=True)
    jobs = [(root,k,v,masked) for v in DROP for k in range(4)] + [(root,-1,'full',masked)]
    with ProcessPoolExecutor(4) as pool:
        list(pool.map(fit_job,jobs))
