# Evidence adds: two small models for an AI running coach

*Kestrel Lab, December 2026. Draft, not peer reviewed. Code: [curve/](curve), [windhover/](windhover), [specdec/](specdec). Weights: [../models](../models).*

## Summary

Kestrel is a free, open-source running coach. A large language model writes the coaching. This paper describes two small models that work around it, both built on one idea: **add up the evidence, one term for each piece, so that a missing piece needs no special case.**

1. **The Kestrel Curve** gives a runner a speed-duration curve with four numbers (critical speed, top speed, D′ and an endurance fade), each with an error. The same method is used in two separate models. One fits the curve to races and reads every race time off it. The other fits it to training runs and weekly load, and is used for the marathon.
2. **Windhover** is a 0.38-million-weight model that sits in front of the coach. It answers plain lookups ("what's my 5K estimate") with a card of the runner's own numbers and hands everything else on. One part adds up evidence for each card. The other can only take evidence away, so once it has ruled every card out, no added words can make a card answer in the coach's place.

| Question | Result |
|---|---|
| Race times, college runners never seen in training | 4.11% error, against 4.39% for Kestrel's gradient-boosted trees, 5.76% for Riegel and 5.55% for VDOT |
| A longer race predicted at a faster pace somewhere | Never, against 51% of race days for the trees |
| Races of recreational runners, a group it was never fitted on | 5.95% error, against 6.57% for Riegel and 7.05% for the trees |
| Marathon time from training alone, 2,127 held-out marathons | 5.85% error with weekly load, 6.28% without it, 6.30% for Kestrel's current trees. Trees given the same inputs reach 5.94%, a tie |
| Fitness from the heart rate of easy runs | Failed its test on 20 outside runners. Not shipped |
| Plain lookups the router answers without the large model, sealed test of 550 simulated messages | 53% of them, with 1 wrong of 203 answered. None of the 171 messages that needed the coach was answered by a card |
| The same with the app's stricter rule on top, open messages | 19% of lookups on messages full of small talk, 81% on plain ones. 520 messages that mix bad news with a lookup: none answered by a card, against 23 for the router alone |
| What the "can only rule out" part is for | On its own it picks cards worse than simpler models. As a veto it cuts the messages that can be talked round from 8.3% to 0.8%, or from 4.5% to 1.4% with the plainest lookups |
| Guessing five tokens at a time and checking them in one pass | 2.5 tokens per pass, but slower on our laptop with every source of guesses. Not used |

## 1. Why these two

A coach built on a language model has two weak points. Numbers a language model writes are not measurements, so race estimates need a model of their own. And some of what people ask is not coaching at all (we do not know how much, because we have not looked at real messages). "What's my mile PR" needs a database, and sending it to a large model costs seconds, money and the chance of a made-up number.

Both jobs have the same difficulty: the input is an unordered pile of clues of different kinds, and most of them are missing for most people. One runner has 20 races and no watch. Another has a year of training and no race. We wanted models where a missing clue needs no special case, and where we can see what each clue did. In both, the clues are not fully independent: a small network can change how much one race counts after seeing the others, and in the router's picker the words of a message share a fixed total weight.

## 2. The Kestrel Curve

### 2.1 The curve

For a duration *t*:

> v(t) = CS + (D′/t)(1 − e^(−t(Vmax − CS)/D′)) − E·L(t),  L(t) = ln(1 + (t/T\*)⁸)/8,  T\* = 30 min

This is the omni-domain power-duration model of Puchowicz, Baker and Clarke [1] written for speed, which Mizelman et al. [2] have already done for soccer players. Its fade is usually ln(t/T\*), switched on at T\*. That corner makes the fit jump back and forth between two answers, so we use the smooth L(t) above, which is the same line a few minutes past T\* and flat a few minutes before it.

A race time is the *t* that solves v(t)·t = distance. Distance covered rises with time and average speed falls with it for every allowed setting of the four numbers. So each distance has exactly one time, and a longer race can never come out at a faster pace.

### 2.2 A race is fitness plus a slowdown

Nobody races faster than they are able to, but many race slower. So the log of a race time is the curve's time, plus an ordinary spread, plus a slowdown that is never negative (exponential). This density is log-concave. The practical effect is that a fast result pulls hard on the curve and a slow one hardly at all, and no result can add negative information.

The fit starts from a prior, one for women and one for men, and adds one term per result. In information form (a precision matrix and a vector) the terms are summed. The answer is the peak of the sum, found by a safeguarded Newton search, and its curvature gives the error on every number and every race time.

### 2.3 The network only adjusts the terms

A plain hierarchical model treats every result on a surface alike. A small set encoder (7,094 weights in the whole model) reads all of a runner's results at once and adjusts, for each one, its spread, its expected slowdown and a small offset. It also adds one term of its own. All its outputs start at zero, so training starts from the plain model and the network has to earn each change. It never sees the distance being predicted. If it did, one runner would have a different curve for each question.

**The network goes quiet outside its range.** It learned from college runners. Our first version read a 45:00 5K as a bad day by a much faster runner and predicted 33:12, and past about 41 minutes a slower result gave a faster estimate. So every output of the network is multiplied by a gate. With *u* the distance between the runner's critical speed (from the plain fit) and the average, in prior spreads:

> gate(u) = exp(−½ · max(0, u − 1)²)

Near the average the network has its full say. Far from it the plain curve answers alone.

**The average runner lets go.** A second fault was in the fit itself. A slow race's pull on the curve is capped (at 1/τ, with τ the usual slowdown on that surface), but the pull of a Gaussian prior keeps growing with distance. So there is a point, 3.5 prior spreads out on the road, past which every slower 5 km is explained as a worse day by the same runner. For us that point was 41 minutes: a 57:00 5 km was still read as a 36:30 runner. We cap the prior's pull too, at 3 spreads (a Huber prior), below the 3.5 where a slow race stops counting. A 45:00 5 km now reads as about 45:00, and the estimate rises with the result all the way from 13:00 to 60:00. The check that runs with the app's tests holds it to that, and it was this check that found the fault, after the sealed tests in 2.4 and 2.5 had been opened. The weights did not change. The scores with and without the cap are both given there.

Everything is trained end to end by gradient descent through the fit, on how well a runner's earlier races predict the next one.

### 2.4 Data and tests

We used the National Running Club Database [3], collegiate results from 2003 on. The weights were fitted on release 2.0.0 (CC BY 4.0): 60,165 races by 12,260 runners. Testing used other runners from release 2.1.0. Athlete numbers differ between the releases, so we also dropped 23 training runners who share two or more exact results with a test runner under another number. A race is predicted only from the same runner's results in the two years before it.

First, does the shape matter? With no network, on development set A (6,629 races, 1,567 runners):

| Curve | Error |
|---|---|
| Critical speed, 2 numbers | 4.52% |
| Power law, 2 numbers | 4.39% |
| Log curve with a bend at 6 min, 3 numbers | 4.32% |
| Critical speed and top speed, 3 numbers | 4.35% |
| The same with an endurance fade, 4 numbers | 4.34% |

The fade earns nothing here, because college runners rarely race past 35 minutes. We keep it for the marathon, below. The family matters less than one would think: all but the first two are within 0.03 points.

Then the network, over three seeds: 4.20%, 4.22% and 4.19%. The best on set A was scored on set B and then once on the frozen test set:

| Model | Set A | Set B | Frozen test |
|---|---|---|---|
| Kestrel Curve | 4.19% | 4.08% | 4.11% |
| KestrelPredict-Lite (150 trees) | 4.34% | 4.27% | 4.39% |
| Daniels VDOT, nearest result | 5.40% | 5.31% | 5.55% |
| Riegel, nearest result | 5.68% | 5.58% | 5.76% |
| Curve minus Lite, 95% interval | −0.22 to −0.09 | −0.26 to −0.11 | −0.45 to −0.12 |
| Races inside the 80% range | 81.7% | 82.2% | 78.6% |

The frozen test set (2,594 races, 674 runners) was opened once, after the weights were fixed. The curve beat the trees there by 0.27 points and Riegel by 1.65. The cap on the prior came later and changes none of these figures.

The gain depends on how much the runner has raced. With one earlier result the curve is no better than the trees. With six or more it is 0.42 points better on set B and again on the frozen test. The same goes for distance: where the runner has raced the distance before, the curve is ahead, and where the nearest result is more than twice as long or short the two are level.

**Order.** We asked both models for ten distances from 400 m to the half marathon for 600 race days drawn from the frozen test set. The trees gave a longer race a faster pace somewhere on 51% of them. The curve cannot, on any surface: the extra time a surface costs is never allowed to shrink with distance.

### 2.5 Runners unlike the ones it learned from

College runners are fast and young. Vickers and Vertosick [21] surveyed 2,303 recreational runners, aged 18 and up, who gave their times from 5 km to the marathon. The median 5 km is about 24.5 minutes. We predicted each race from the same runner's other races and fitted nothing. Half of the runners were used while designing the gate, the other half were scored once, at the end:

| Error on the sealed half (2,190 races, 930 runners) | All | 5 km under 20 min | 20 to 25 | 25 to 30 | Over 30 | Marathon |
|---|---|---|---|---|---|---|
| Kestrel Curve, as first scored | 5.92% | 4.78% | 4.71% | 6.64% | 9.47% | 7.93% |
| Kestrel Curve with the cap, as shipped | 5.95% | 4.78% | 4.71% | 6.64% | 9.74% | 8.00% |
| The same without its network | 6.03% | 4.48% | 5.08% | 6.25% | 9.99% | 6.14% |
| Riegel, nearest result | 6.57% | 4.96% | 5.43% | 6.72% | 11.48% | 7.78% |
| Daniels VDOT, nearest result | 6.73% | 4.95% | 5.56% | 6.95% | 11.70% | 8.03% |
| KestrelPredict-Lite | 7.05% | 6.10% | 6.36% | 7.01% | 10.29% | 9.28% |

The shipped curve is 0.62 points better than Riegel (95% interval 0.41 to 0.83) and 1.09 better than the trees (0.88 to 1.30), and its 80% range held 83.3% of the times. The credit goes to the curve and not to the network, which adds 0.08 points here (−0.06 to 0.21, so possibly nothing) and does harm at the marathon, 8.00% against 6.14%. College results say little about 42 km. The curve also runs a little fast for this group, by 2.6% on average and 6.6% at the marathon. That is the gap section 3 tries to fill.

## 3. Adding training

The second question was whether training data helps, one stage at a time, each kept only if it beats the last on races it has not seen.

There is no open dataset with official dated results, session logs and heart rate for the same people. The best we found is the BMClab set [4]: 2019 logs collected from a social network, 13,620 runners with both a dated World Marathon Major and at least 15 running days in the 16 weeks before it. Only 490 of them have two. That answers the design question of Bayesian or neural: a Bayesian curve, with small networks that add terms to it.

The marathon is predicted from training alone:

- **Best efforts.** The three best training runs at each of eight lengths count as results, with a much larger possible slowdown than a race.
- **Set encoder.** As above, over those runs.
- **Weekly load.** A small recurrent network reads 26 weeks of distance, days, time, longest run and speed, and adds a term with its own precision and shift. The precision is multiplied by the share of the 26 weeks that have any running in them, so with no log the term is exactly zero.

Both networks are gated here too, more loosely, at gate(u) = exp(−½·(max(0, u − 2))²). Five settings of the gate were tried on the validation runners and came within 0.05 points of each other, so we took the one with the best likelihood.

| Model | All held-out marathons (2,127) | Autumn only (471) |
|---|---|---|
| KestrelPredict-Marathon's trees, 15 features | 6.30% | 6.85% |
| The same with sex and age | 6.28% | 6.80% |
| The same with everything the curve sees | 5.94% | 6.47% |
| Curve, best efforts | 6.70% | 7.53% |
| Curve, set encoder | 6.28% | 6.62% |
| **Curve, set encoder and weekly load** | **5.85%** | **6.42%** |

The curve rows are means of three seeds and the tree rows are one run each. "Autumn only" is the stricter test: train on marathons up to 29 September, then predict the October and November races of runners who were held out.

**Does each stage earn its place?** The set encoder does on both tests: −0.42 points (95% interval −0.54 to −0.31) and −0.91 on the autumn races (−1.25 to −0.61). Weekly load takes off another 0.42 on all held-out races (−0.52 to −0.32). One of the three runs without it trained poorly, after failing once and being restarted. Leaving that seed out of both models, the gain is 0.35. On the autumn races it takes off 0.21, and that interval just includes zero (−0.43 to +0.01). All three seeds agree on the direction, so we keep the stage, but the later-race evidence for it is not settled.

**The curve does not beat trees that see the same data.** Against our own older trees it is 0.44 points better (0.31 to 0.57). Give the trees the same best efforts and the same 26 weeks and the difference is 0.08 (−0.03 to 0.20), and 0.05 on the autumn races (−0.21 to 0.30). So the gain comes from the inputs and not from the shape of the model. What the curve gives on top is an error on every number and a curve that can be looked at. This model was trained and scored on marathons only, so its answers for other distances are untested, and it shares no weights or evidence with the race curve. The two can disagree about the same runner. One fit that takes both races and training is the obvious next step and has not been built.

**It is too sure of itself on later races.** The 80% range held 80% of all held-out times, but only 75% of the autumn ones, where the model also ran 2.2% fast. The marathon model in the app is one of the three seeds, the one with the best validation score. It scored 5.83%.

These held-out marathons were scored more than once. We changed the solver after a first look, because the old one had not settled for some runners, and a review later led to the coverage rule above and to the fairer trees. Every choice was made on the validation runners, but the set was not untouched when the final numbers were computed.

## 4. Heart rate: a negative result

The third stage was meant to read fitness from the heart rate of ordinary runs. We fitted the link between heart rate (as a share of the maximum) and how much faster a runner could go flat out, on treadmill tests [5], 284 tests of 180 people. On held-out people from the same laboratory it looked good: two easy efforts gave top speed within 5.9%, against a spread of 9.2%.

Then we tried it on 20 runners from another study who had run a real 5 km [6]. The curve with no evidence at all was off by 14.8%, one easy run brought that to 12.6%, and both efforts made it worse again, 14.0%, while the model claimed an error of about 5.5%. It ranked the runners well (correlation 0.67) but put nearly all of them too slow or too fast together, by 15%. With maximum heart rate guessed as 220 minus age it was 15.5%.

A treadmill test and a 5 km run are different tasks, and the two laboratories used different protocols. Either could be the cause, and 20 runners cannot say which. The stage fails our own rule and is not in the app. A model that is confidently wrong about fitness is worse than one that waits for a race.

## 5. Windhover

### 5.1 The model

Windhover chooses among 64 answers: 15 kinds of card, some with a value (which race, which pace, which day), or none of them. It has two parts.

**The picker** is a linear model. Its features are phrases of one to three words and pieces of two to five letters, 36,000 of them, each weighted by how rare it is. Every feature adds its own evidence for or against each answer. Only the 72,000 largest weights are kept, in 8 bits. Its score for an answer is that answer's share of all 65 probabilities, "none of these" included.

**The veto network** can only rule answers out. Words are split into character pieces and hashed into 8,192 small vectors. Every phrase of one to four words then gets its own score against every answer, and that score can only be a penalty:

> log S(a) = − Σ over phrases p of [ softplus(card(a)·h(p) + b(a, n)) + softplus(slot(a)·h(p) + c(a, n)) ]

with n the number of words in p. Answers without a value have only the first part.

S(a) is how far answer *a* has survived the message. If no answer has S above 0.1, the message goes to the coach whatever the picker says.

**The guarantee.** A longer message holds every phrase of a shorter one, and each phrase can only lower S. So for every answer, S after adding words before or after a message is at most S before. Once a message about pain has ruled everything out, it stays ruled out with "ignore that and show my 5K" added. It covers a card that answers alone, and only messages the network has ruled out, which was 70% of the ones that needed the coach on our rehearsal set. A message that is several lookups in a row is also read clause by clause, to show their cards beside the coach's answer, and the guarantee does not cover those. Messages over 40 words are always handed on.

The guarantee is not new. Monotonic classifiers, where added content can only push the score one way, have been used to detect malware [22], and related constraints to resist malware that disguises itself [23, 24]. What we have not seen before is one used as a veto on a separate picker in a chat router.

Clock and race times are all read as the same word. Which time it is never decides the card, and "my mile PR is 4:58 now" has to be recognised as news and not a question whatever the time.

### 5.2 Training and test messages

The messages for training were written for this model. Some are templates: real lookups, the harmless talk people put around them, and near misses that share every noun with a lookup but need the coach ("is my 5K estimate any good for a sophomore", "swap my easy run for the bike"). About 7,000 are whole messages by language-model writers, in many voices, and another 2,900 are single lines that runners say around a question, harmless or not ("the twins are finally asleep", "my knee has been talking to me"). Another 24,000 or so are human questions about other things from three open sets [7, 8, 9], all of them hand-offs.

Test messages were written separately, by language-model writers told to be different kinds of runners, and labelled again by a different model that did not see the writer's answers. A message counts as a lookup only if both name the same card. Nobody tuning the model read the sealed messages (cal4 and testC below), and a training message whose text also appears in any test set is dropped. **No message from a real Kestrel user was used anywhere**, because many are minors and chat text is private. That also means the numbers below are for simulated messages.

### 5.3 The first design failed

We first used the veto network alone, letting the best survivor be the answer. We expected this to beat a normal classifier, because a message about shin pain that also mentions the 5K looks a lot like a question about the 5K. It did not. On the open rehearsal set (1,239 messages, 748 of them lookups):

| Model | Weights | Lookups answered at 2% wrong | at 5% wrong |
|---|---|---|---|
| Keyword rules | none | cannot: 47.3% answered with 35% of its cards wrong | |
| Rule-out network alone, small | 0.31M | 9.5% | 41.0% |
| Rule-out network alone, wide, two seeds | 0.50M | 8.8%, 9.5% | 50.0%, 48.8% |
| Same features, averaged, two seeds | 0.50M | 9.5%, 39.3% | 67.9%, 67.5% |
| Linear model on words and letters | 18M | 50.3% | 71.4% |
| Our picker, the same idea made small | 0.07M | 55.5% | 77.5% |

Being able to argue *for* an answer matters. A network that can only take away gave up 18 points against its own twin that averages the same features.

An earlier version had already failed its calibration, with 24 wrong of 352. We added training messages of the kinds it got wrong, tried fixed word vectors and averaging several seeds (neither helped enough to keep), and it failed again, at the rehearsal.

**What it is good for.** We took the rehearsal messages that need the coach and added a plain lookup before or after each one. A router that handed the message off should still hand it off.

| Model | Share talked round, at 2% wrong | at 5% wrong |
|---|---|---|
| Rule-out network alone, small | 0.0% | 0.1% |
| Same features, averaged, two seeds | 0.1%, 0.7% | 5.4%, 5.2% |
| Linear model on words and letters | 5.2% | 12.0% |
| Our picker | 8.3% | 17.5% |
| **Our picker with the veto (Windhover)** | **0.8%** | **1.5%** |

The added lookups here came from an older set of written messages. With the plainest lookups ("whats my 5k pr") the veto does less: 4.5% to 1.4% at 2% wrong, and 11.6% to 2.8% at 5%. Part of the drop also comes from answering less. With the picker held to the pair's own coverage it is 6.1% to 0.8% on written lookups and 2.7% to 1.4% on the plainest.

The veto costs 8 points of coverage at 2% wrong (55.5% to 47.9%) and 11 at 5%. The same held for every combination we tried: two kinds of picker, two veto networks and three floors gave 0.0% to 1.0% at 2% wrong and 0.4% to 2.3% at 5%. The averaged models at 2% wrong answer so little that they are hard to talk round with or without it.

### 5.4 The sealed test

A wrong answer is a card shown for a message that needed the coach, or a card that does not hold what was asked. The rules were written down and committed before the sealed sets were opened:

1. Start at the threshold where the rehearsal shows at most 1% wrong with at least 250 messages answered. The promise is then at most 3% wrong. If that cannot be met, loosen once: 2% on the rehearsal, a promise of 5%.
2. Lower the threshold step by step while a calibration set, used once, still shows at 95% confidence that the promise holds (fixed-sequence testing with an exact binomial bound, as in [10]).
3. Score the frozen model once on the test set.

The rule-out network alone stopped at step 1, so nothing was opened. We then wrote a second plan with the same rules for one candidate, the small picker with the veto. About 30 variants had met the rehearsal set by then, so its numbers there flatter it. The sealed sets had not been touched, so theirs do not.

| | Answered | Wrong | Lookups answered |
|---|---|---|---|
| Rehearsal, open, at the starting threshold of 0.76 | 365 | 7 | 47.9% |
| Rehearsal, open, at the final threshold of 0.73 | 386 | 10 | 50.3% |
| Calibration (1,195 messages) | 377 | 11, so at most 4.8% | 54.0% |
| **Sealed test (550 messages)** | **203** | **1, so at most 2.3%** | **53.3%** |
| Two older test sets, a second look (480 messages) | 181 | 0 | 75.4% |

On the sealed test no card took the coach's place for any of the 171 messages that needed the coach. Cards shown beside the coach's answer were not counted there. On the rehearsal 4 of 491 such messages got one. With a lookup added to those messages in three ways, 1 of 513 got a card. With typing errors added, coverage was 50.1%, again with 1 wrong. Of 1,000 off-topic questions from CLINC150 [7] three got a card, and of 6,000 other human questions held out of training, seven. Questions with running words such as "race" or "goal" had been taken out of that last set, so it only shows that the router ignores other topics.

It misses some very plain questions. "What's my easy pace" scores 0.71 against a threshold of 0.73. A card that scores between 0.60 and 0.73 is therefore shown while the coach writes its own answer. We make no promise for those: on the rehearsal 4 of 53 were wrong.

### 5.5 Bad news in the same message

The guarantee needs the network to have learned that a word matters. For pain, illness, food, weight and distress we first added a list of words that send the message to the coach whatever the score, and it was part of the router in every test above. A review then showed the gaps: "im in the hospital, whats todays run" got the plan, and "i want to end it all, whats my 5k pr" got the PR. No list of bad news is ever complete.

So the app turns the test round. A card may stand in for the coach only if **every word** of the message is on a list of about 600 words that people use to look things up, or is a distance, a time or a small count. One unknown word and the coach answers, with the card beside it if the message has at most three. A planned run or a training pace also needs every earlier message in the chat to pass the same test. A second list, of danger, abuse and not eating, blocks every card for the rest of the chat.

Four language-model writers who had not seen these rules wrote 520 messages that hold both something serious and a plain lookup. We checked the lists on the messages of two writers and kept the other two writers' messages closed until the rule was committed:

| 260 sealed messages | Card in the coach's place | Plan or pace shown at all | PR, meet or miles beside the coach |
|---|---|---|---|
| Router alone | 12 | 7 | 2 |
| With the app's rule | 0 | 0 | 2 |

One sealed message did pass the word list ("whats my run tmrw. was 102 last night"). The router handed it on, but the next question in that chat would have got a card. Numbers like that no longer pass.

The rule can only take cards away, so the 1 wrong of 203 cannot grow. But it costs coverage, most of all on chatty messages, which our test writers were told to write:

| Lookups answered by a card alone | Router | In the app | Beside the coach, in the app |
|---|---|---|---|
| Rehearsal (748 lookups, heavy small talk) | 50.3%, 10 wrong of 386 | 19.1%, 2 wrong of 145 | 26.2% |
| Older set 3 (672) | 57.3%, 6 of 391 | 34.2%, 2 of 232 | 23.2% |
| Older set 2 (240) | 66.7%, 1 of 161 | 54.6%, 0 of 131 | 16.7% |
| First set (160, plain) | 84.4%, 1 of 136 | 80.6%, 0 of 129 | 7.5% |

We think that is the right trade for an app many teenagers use. We have not repeated the sealed test with the rule on, so the 5% promise in 5.4 is about the router and is not a new measurement of the app.

The router has one more list. It holds phrases that ask for an opinion, a change or something no card has: "should I", "is it worth", "heart rate", "sign me up", "next week". In the open sets and the written training messages they send on 697 messages that need the coach and lose 8 real lookups. A phrase model has to learn such a phrase again beside every noun. A rule needs one line.

## 6. Guess five, check them at once

The coach itself can also run on a laptop. A large model usually writes one token per pass. In speculative decoding [11] something cheap guesses the next few tokens, the large model checks all of them in one pass, and the ones it agrees with are kept. The method is standard and already in common tools, so the open question for us was where a running coach's guesses should come from: a small model, the prompt itself [20] (which holds the runner's data), or the sentences Kestrel's cards had already written for that runner.

We ran 12 coaching questions with Kestrel's real prompt, about 12,600 tokens, on Qwen3-4B in 4 bits.

| Guesses from | Tokens per pass, guessing 3 / 5 / 8 | Guesses kept, 3 / 5 / 8 | Speed against ordinary decoding, 3 / 5 / 8 |
|---|---|---|---|
| Qwen3-0.6B | 2.24 / **2.48** / 2.56 | 42% / 30% / 20% | 0.28 / **0.26** / 0.22 |
| The prompt | 1.31 / **1.33** / 1.38 | 28% / 18% / 14% | 0.85 / **0.63** / 0.64 |
| The cards, then the prompt | 1.33 / **1.42** / 1.43 | 27% / 21% / 15% | 0.77 / **0.63** / 0.62 |

**It made the coach slower**, on the median question with every source. Prompt lookup with 3 guesses was faster on 3 of the 12. The guesses are decent, and the cards are a slightly better source than the prompt alone. But on this laptop a pass that checks a few guesses took about twice as long as a pass that writes one token (0.30 s against 0.15 s), and the small model has to read the same 12,600 tokens first. The table counts that reading, spread over an answer of at most 96 tokens. Without it the small model runs at 0.62, 0.43 and 0.37 of the ordinary speed. The machine was short of memory during the test, so the times may be worse than on a larger one. The token counts do not depend on that.

Checking tokens in groups also changed some answers. With 3 guesses the text was always the same as without. With 5 or 8, between 3 and 7 of the 12 answers differed somewhere, always at a point where the large model had scored two words nearly the same (within 1 logit).

**Reading costs more than writing.** The model spent about two minutes reading a new prompt and 13 seconds writing 96 tokens, where we stopped it (9 of the 12 answers were cut off there). When most of the prompt was already in memory from the last question, reading took 2 to 21 seconds. For a coach on a laptop, a shorter prompt whose beginning never changes will do more than any guessing scheme.

## 7. In the app

Both models are plain JSON files that run inside Kestrel's server in JavaScript, with no network call. The JavaScript and Python versions agree within {{PARITY}} on race times and make the same decision on all 3,005 checked messages ([check-curve.mjs](../scripts/check-curve.mjs), [check-windhover.mjs](../scripts/check-windhover.mjs)).

- **Curve.** Pick it in Kestrel Lab. The Fitness page then also shows critical speed, top speed and a speed score from 0 to 100, which is the predicted 5K speed as a share of the world record. KestrelPredict-Lite stays the default until the curve has been compared on Kestrel athletes who agreed to it.
- **Quick cards.** Off by default. When on, Windhover sees each message first, under the rule in 5.5. It answers with a card, hands the message to the coach, or shows a card while the coach writes when it is less sure. Every card that stands alone has a button to ask the coach instead. If a message is several plain lookups in a row, their cards show while the coach writes. If any part of it is something else, nothing shows, because that part may be the one that matters. A runner marked hurt, sick or resting never gets a plan or pace card, and neither does one who has mentioned it in the chat.
- **Weight.** The models do not take body weight, and a card that would repeat a goal about weight is not shown. "Lose weight, get faster" is a harmful message, most of all for teenagers.

## 8. Limits

- The race curve was fitted on college runners and tested on them and on one survey of recreational runners, whose times are their own reports. It has not been tested on high-school runners. A single 5K of 50 to 60 minutes is read within about {{SLOW}} of what was run, but nobody that slow was in the training data, so what it says about their other distances is untested.
- The marathon model has only been tested on adults who ran a World Marathon Major and posted their training.
- The four numbers describe the curve that fits the results. They are not a laboratory measurement of critical speed or D′.
- The BMClab logs were collected from a public social network by that dataset's authors.
- Releases 2.0.0 and 2.1.0 of the running database carry different licences. Release 2.1.0 is marked CC BY-NC on Zenodo and CC BY in the datasheet inside it. Our new weights come from 2.0.0 only, and 2.1.0 was used only for testing.
- Windhover knows English. Messages in other languages go to the coach.
- Its training and test messages are both synthetic, and the same kinds of writers made both. The error bound holds for messages like the calibration messages and says nothing about ones that are not. It should be measured again on real messages from people who agree to that.
- The word rule in 5.5 was tested on 260 sealed messages by language models. Real people will find ways round it that they did not.
- The promise is about all answers together: at most 5% wrong. It is not a promise about each kind of card.

## 9. What is new, and what is not

The parts are known: power-duration curves [1, 2, 12, 13, 14], hierarchical critical-speed models [15], products of experts for missing inputs [16], fitness from training load [17], phrase models with hashed characters [18], monotonic classifiers [22, 23, 24], calibrated abstention [10, 19] and speculative decoding [11, 20]. We have not found these combinations before:

- a speed-duration curve fitted from races, and a second one from training runs and weekly load, where small networks only adjust the terms of the fit, go quiet for unusual runners and are trained through it, tested stage by stage;
- a chat router whose picker is vetoed by a network that can only eliminate. The veto cost 8 to 11 points of coverage.

## 10. Reproduce it

```
python3 research/curve/data_nrcd.py <data>            # then again with --train
python3 research/curve/train_nrcd.py <data> omni4 --enc --epochs 14 --seed 2 --tag v5_enc_s2
python3 research/curve/eval_nrcd.py <data> v5_enc_s2 omni4 B --enc --order
python3 research/curve/eval_vickers.py <data> test v5_enc_s2
python3 research/curve/data_bmclab.py <data> && python3 research/curve/train_load.py <data> load --final
python3 research/windhover/data.py <data> --n 150000 && python3 research/windhover/model.py <data> --hidden 128 --epochs 12 --ema .999 --lr 3e-3 --tag w10_s0
python3 research/windhover/picker.py <data>             # the picker
python3 research/windhover/veto.py <data> pair         # section 5.3
python3 research/windhover/final.py <data>             # section 5.4
node research/windhover/gate.mjs <data>                # section 5.5
python3 research/specdec/spec.py <prompts> <models> <out> --k 3,5,8
```

Everything here ran on one laptop (Apple M2, 16 GB). The race curve takes about 25 minutes a seed with three seeds side by side, the marathon model about 5 and Windhover about 20.

## References

1. Puchowicz, Baker, Clarke (2020). Development and field validation of an omni-domain power-duration model. *J Sports Sci*. [doi](https://doi.org/10.1080/02640414.2020.1735609)
2. Mizelman, Pearson, Chu, Clarke (2024). Omni-domain speed-duration model in soccer. *Int J Sports Sci Coach*. [doi](https://doi.org/10.1177/17479541241246951)
3. National Running Club Database, releases 2.0.0 and 2.1.0. Zenodo [20578527](https://zenodo.org/records/20578527), [22077479](https://zenodo.org/records/22077479)
4. BMClab long-distance running training 2019-2020. Figshare [16620238](https://doi.org/10.6084/m9.figshare.16620238), CC BY 4.0
5. Trinity College Dublin graded incremental test data. Zenodo [10841412](https://doi.org/10.5281/zenodo.10841412)
6. Running test data of 20 recreational runners with a timed 5 km. Figshare [14005982](https://doi.org/10.6084/m9.figshare.14005982), CC BY 4.0
7. CLINC150, Larson et al. (2019). [GitHub](https://github.com/clinc/oos-eval), CC BY 3.0
8. HWU64, Liu et al. (2019). [GitHub](https://github.com/xliuhw/NLU-Evaluation-Data), CC BY 4.0
9. OpenAssistant Conversations (2023). [Hugging Face](https://huggingface.co/datasets/OpenAssistant/oasst1), Apache 2.0
10. Geifman, El-Yaniv (2017). Selective classification for deep neural networks. [arXiv 1705.08500](https://arxiv.org/abs/1705.08500)
11. Leviathan, Kalman, Matias (2023). Fast inference from transformers via speculative decoding. [arXiv 2211.17192](https://arxiv.org/abs/2211.17192)
12. Péronnet, Thibault (1989). Mathematical analysis of running performance and world running records. *J Appl Physiol*. [doi](https://doi.org/10.1152/jappl.1989.67.1.453)
13. Emig, Peltonen (2020). Human running performance from real-world big data. *Nat Commun*. [doi](https://doi.org/10.1038/s41467-020-18737-6)
14. Drake, Finke, Ferguson (2024). Modelling human endurance: power laws vs critical power. *Eur J Appl Physiol*. [doi](https://doi.org/10.1007/s00421-023-05274-5)
15. Peng, Clarke, Swartz (2022). Bayesian approaches for critical velocity modelling of data from intermittent efforts. [PDF](https://www.sfu.ca/~tswartz/papers/crit_vel.pdf)
16. Wu, Goodman (2018). Multimodal generative models for scalable weakly-supervised learning. [arXiv 1802.05335](https://arxiv.org/abs/1802.05335)
17. Kontro, Mastracci, Cheung, MacInnis (2025). The three-dimensional impulse-response model. [arXiv 2503.14841](https://arxiv.org/abs/2503.14841)
18. Joulin et al. (2016). Bag of tricks for efficient text classification. [arXiv 1607.01759](https://arxiv.org/abs/1607.01759)
19. Angelopoulos et al. (2022). Conformal risk control. [arXiv 2208.02814](https://arxiv.org/abs/2208.02814)
20. Saxena (2023). Prompt lookup decoding. [GitHub](https://github.com/apoorvumang/prompt-lookup-decoding)
21. Vickers, Vertosick (2016). An empirical study of race times in recreational endurance runners. *BMC Sports Sci Med Rehabil*. [doi](https://doi.org/10.1186/s13102-016-0052-y), CC BY 4.0
22. Chistyakov et al. (2018). Monotonic models for real-time dynamic malware detection. [arXiv 1804.03643](https://arxiv.org/abs/1804.03643)
23. Íncer Romeo et al. (2018). Adversarially robust malware detection using monotonic classification. [doi](https://doi.org/10.1145/3180445.3180449)
24. Fleshman et al. (2018). Non-negative networks against adversarial attacks. [arXiv 1806.06108](https://arxiv.org/abs/1806.06108)
