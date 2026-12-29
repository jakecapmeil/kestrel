"""The runner table as one padded batch per split, and the same runners' `fair` targets (data_gc.py) as <split>_fair.pt.   python3 build_gc.py <data dir> dev|test"""
import pickle, sys, torch
from sense import build
A = pickle.load(open(f'{sys.argv[1]}/gc/{sys.argv[2]}.pkl', 'rb')); b = build(A); torch.save(b, f'{sys.argv[1]}/gc/{sys.argv[2]}.pt')
torch.save(build([{**a, 'tg': a['fair']} for a in A]), f'{sys.argv[1]}/gc/{sys.argv[2]}_fair.pt')
if sys.argv[2] == 'dev': print(len(b['ty']), 'targets,', int(b['who'].max()) + 1, 'runners, clues', round(float(b['mask'].sum(1).mean())), '; with an earlier race', int((b['race'] * b['mask']).sum(1).gt(0).sum()), '; with heart rate', int((b['x'][..., 1] * b['mask']).sum(1).gt(3).sum()))
