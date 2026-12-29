# Evidence adds: small models for an AI running coach

*Kestrel Lab, December 2026. Draft, not peer reviewed. Code: [curve/](curve), [windhover/](windhover), [specdec/](specdec). Weights: [../models](../models).*

## Summary

Kestrel is a free, open-source running coach. A large language model writes the coaching. This paper describes two small models that work around it, and a front door that joins the first one to a runner's training log. All are built on one idea: **add up the evidence, one term for each piece, so that a missing piece needs no special case.**

1. **The Kestrel Curve** gives a runner a speed-duration curve with four numbers (critical speed, top speed, D′ and an endurance fade), each with an error. The same method is used in two separate models. One fits the curve to races and reads every race time off it. The other fits it to training runs and weekly load, and is used for the marathon.
2. **Windhover** is a 0.38-million-weight model that sits in front of the coach. It answers plain lookups ("what's my 5K estimate") with a card of the runner's own numbers and hands everything else on. One part adds up evidence for each card. The other can only take evidence away, so once it has ruled every card out, no added words can make a card answer in the coach's place.

| Question | Result |
|---|---|
| Race times, college runners never seen in training | 4.11% error. New boosted trees that see the same results and dates reach 4.06%, a tie. Kestrel's current trees 4.39%, VDOT 5.55%, Riegel 5.76% |
| A longer race predicted at a faster pace somewhere, 800 m to the half marathon | Never, against 3% of race days for either kind of trees |
| Races of recreational runners, a group nothing was fitted on | 5.79% error, against 6.35% for Riegel, 6.51% for the new trees and 6.99% for the current ones. The survey has no dates. Against trees fitted without them the lead is about half a point |
| Marathon time from training alone, 2,127 held-out marathons | 5.85% error with weekly load, 6.28% without it, 6.30% for Kestrel's current trees. Trees given the same inputs reach 5.94%, a tie |
| Fitness from the heart rate of easy runs, learned in a laboratory | Failed its test on 20 outside runners. Not shipped |
| Races and a watch log together, 279 runners never seen (section 8) | Adding the log to past races takes the error from 6.28% to 4.53%. On 1,205 test runs picked without looking at the runs before them it goes from 7.02% to 6.31%, a gain of 0.7 points and not 1.75. Heart rate helps with one to three runs and no race, and adds about nothing once there is a race |
| One front door, or a separate model for every set of inputs | A tie. The front door that ties is itself half routed trees |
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

**The network goes quiet for unusual runners.** It learned from college runners. Our first version read a 45:00 5K as a bad day by a much faster runner and predicted 33:12, and past about 41 minutes a slower result gave a faster estimate. So every output of the network is multiplied by a gate. With *u* the distance between the runner's critical speed (from the plain fit) and the average for their sex, in prior spreads:

> gate(u) = exp(−½ · max(0, u − 1)²)

The average is a 5K of about 22:40 for women and 19:00 for men. The network has its full say from about 20 to 26 minutes for women and 16:40 to 21:40 for men, and fades out beyond. Far from the average the plain curve answers alone.

**The average runner lets go.** A second fault was in the fit itself. A slow race's pull on the curve is capped (at 1/τ, with τ the usual slowdown on that surface), but the pull of a Gaussian prior keeps growing with distance. So there is a point past which every slower race is explained as a worse day by the same runner. With our weights a man's road 5K of 60:00 would be read as 26:23, and so would one of 35:00. We cap the prior's pull too (a Huber prior). The cap must be shorter than the point where the average runner starts to win, and that point can be computed from the weights: it is where the prior's pull along the race's own direction equals 1/τ. For the shipped weights it comes first for an 800 m, at 2.15 prior spreads, so the cap is at 2.0. A 45:00 5K now reads as 45:04, a 57:00 as 57:04, and the estimate rises with the result all the way from 13:00 to 60:00. The check that runs with the app's tests holds it to that. The same check, a simple sweep of made-up 5K times, is what found this fault, twice. No test on real runners had.

Everything is trained end to end by gradient descent through the fit, on how well a runner's earlier races predict the next one.

### 2.4 Data and tests

We used the National Running Club Database [3], collegiate results from 2003 on. The weights were fitted on release 2.0.0 (CC BY 4.0): 55,463 races by 11,239 runners, with 4,702 races by 1,021 more used to choose between runs. Testing used other runners from release 2.1.0. Athlete numbers differ between the releases, so we also dropped 23 training runners who share two or more exact results with a test runner under another number. A race is predicted only from the same runner's results in the two years before it.

First, does the shape matter? With no network, on development set A (6,629 races, 1,567 runners):

| Curve | Error |
|---|---|
| Critical speed, 2 numbers | 4.45% |
| Power law, 2 numbers | 4.32% |
| Log curve with a bend at 6 min, 3 numbers | 4.25% |
| Critical speed and top speed, 3 numbers | 4.25% |
| The same with an endurance fade, 4 numbers | 4.25% |

The fade earns nothing here, because college runners rarely race past 35 minutes. We keep it for the marathon, below. The family matters less than one would think: the last three are the same.

Then the network, over three seeds: 4.12%, 4.13% and 4.13%. The seed with the best validation likelihood was kept.

**A fair opponent.** KestrelPredict-Lite, the trees now in the app, does not see how old a result is, and the curve does. So we fitted new boosted trees on the same rows, with Lite's features and 19 more made from the dates (the age and size of the latest, nearest and best results, the best of the last 60, 180 and 365 days, an age-weighted average, a trend), and chose their settings on the same validation runners.

| Model | Set A | Set B | Frozen test |
|---|---|---|---|
| Kestrel Curve | 4.13% | 4.06% | 4.11% |
| New trees, with dates | 4.08% | 3.97% | 4.06% |
| New trees, without dates | 4.30% | 4.19% | |
| KestrelPredict-Lite (150 trees, no dates) | 4.35% | 4.27% | 4.39% |
| Daniels VDOT, best time at the nearest distance | 5.40% | 5.31% | 5.55% |
| Riegel, best time at the nearest distance | 5.68% | 5.58% | 5.76% |
| Curve minus new trees with dates, 95% interval | −0.02 to +0.10 | +0.04 to +0.14 | −0.03 to +0.12 |
| Curve minus Lite, 95% interval | −0.29 to −0.14 | −0.29 to −0.14 | −0.45 to −0.14 |
| Races inside the curve's 80% range | 81.2% | 81.7% | 78.5% |

**On college runners the curve does not beat trees that see the same data.** They are 0.05 points ahead on the frozen test (2,594 races, 674 runners), which could be chance, and 0.09 ahead on set B, which is not. The curve's lead over Lite is real, 0.28 points, but the trees show where most of it comes from: knowing the dates. The average of the curve and the new trees does better than either, 4.02% on the frozen test, so each knows something the other does not. Lite was probably trained with the fault described below, because our script copies the one that built its data. The new trees without dates have Lite's features and the right sex, and are only 0.05 and 0.08 points better than Lite on sets A and B, so the fault is a small part of the lead at most.

**Order.** We asked the models for ten distances from 400 m to the half marathon for 600 race days drawn from the frozen test set. Lite gave a longer race a faster pace somewhere on 49% of them and the new trees on 36%, but nearly always for 10 km against 8 km and by about 1%. At the six distances the app shows, from 800 m to the half marathon, both did it on 3%. The curve cannot, on any surface: the extra time a surface costs is never allowed to shrink with distance.

**These weights are a refit.** The first ones were trained with a fault in our data script: it read the sex on the race entry, which is blank for 58% of the training rows, and took a blank for a woman. The runner's own sex sits in another column. So 45% of the training rows had it wrong, and the two starting points came out as nearly the same person. A review of the code found it after both sealed tests had been scored, the college one twice (before and after the cap on the prior). We wrote down the rules for the refit before running it ([frozen.txt](curve/frozen.txt)): the same recipe, no new tuning, and the new weights ship whether they score better or worse. So the 4.11% above is the third score on that test. The first weights also scored 4.11%.

### 2.5 Runners unlike the ones it learned from

College runners are fast and young. Vickers and Vertosick [21] surveyed 2,303 recreational runners, aged 16 to 74, who gave their times from 5 km to the marathon. The median 5 km is 22.5 minutes. We predicted each race from the same runner's other races and fitted nothing. The survey gives no dates, so every result counts as 90 days old. Half of the runners were used while designing the gate. The other half:

| Error on the sealed half (2,796 races, 1,150 runners) | All | 5 km under 20 min | 20 to 25 | 25 to 30 | Over 30 | Half marathon | Marathon |
|---|---|---|---|---|---|---|---|
| **Kestrel Curve** | **5.79%** | 3.96% | 5.42% | 6.75% | 9.60% | 5.28% | 7.46% |
| The same without its network | 5.81% | 4.21% | 5.41% | 6.51% | 9.81% | 6.07% | 5.84% |
| Riegel, nearest result | 6.35% | 4.52% | 5.82% | 7.03% | 11.48% | 6.55% | 7.31% |
| Daniels VDOT, nearest result | 6.49% | 4.54% | 5.96% | 7.26% | 11.70% | 6.81% | 7.48% |
| New trees, with dates | 6.51% | 4.97% | 6.24% | 7.02% | 10.31% | 5.52% | 7.18% |
| KestrelPredict-Lite | 6.99% | 5.59% | 6.84% | 7.35% | 10.29% | 6.47% | 8.75% |

**This is where the shape pays.** The trees that tied with the curve on college runners are 0.72 points behind it here (95% interval 0.60 to 0.85), and behind Riegel's one-line formula too. The curve is 0.56 better than Riegel (0.40 to 0.73). Its 80% range held 81.2% of the times.

**0.72 flatters the curve.** The survey has no dates, so 19 of those trees' 40 features have nothing to say. The fair opponent is the set of trees fitted without dates. We thought of it after the sealed half had been scored, so we ran it only on the open half (2,808 races), which had also been used to design the gate. There the curve is at 5.86%, these trees at 6.33% and Riegel at 6.35%. The lead is 0.47 points (0.34 to 0.59), all of it on races up to the half marathon: 5.41% against 5.97%. At the marathon the two are level, 7.81% and 7.87%.

The credit goes to the curve and not to the network, which adds nothing here (0.02 points, −0.05 to 0.09) and does harm at the marathon, 7.46% against 5.84%. College results say little about 42 km. The curve also runs a little fast for this group, by 1.9% on average and 6.2% at the marathon. That is the gap section 3 tries to fill.

This half had been scored before too, three times with the first weights: before the cap, after it, and by the review. Our scoring script then also dropped every time faster than 4:00 a kilometre, a sixth of the data, and the numbers above are after fixing that. On the same races the first weights, with the wrong sexes, score 5.67%, slightly better than the ones we ship, and their network did help here, by 0.23 points. We keep the refit, as we had said we would.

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

**The curve does not beat trees that see the same data.** Against our own older trees it is 0.44 points better (0.31 to 0.57). Give the trees the same best efforts and the same 26 weeks and the difference is 0.08 (−0.03 to 0.20), and 0.05 on the autumn races (−0.21 to 0.30). So the gain comes from the inputs and not from the shape of the model. What the curve gives on top is an error on every number and a curve that can be looked at. This model was trained and scored on marathons only, so its answers for other distances are untested, and it shares no weights or evidence with the race curve. The two can disagree about the same runner. One fit that takes both races and training is the obvious next step. Section 8 tries it on other data.

**It is too sure of itself on later races.** The 80% range held 80% of all held-out times, but only 75% of the autumn ones, where the model also ran 2.2% fast. The marathon model in the app is one of the three seeds, the one with the best validation score. It scored 5.83%.

These held-out marathons were scored more than once. We changed the solver after a first look, because the old one had not settled for some runners, and a review later led to the coverage rule above and to the fairer trees. Every choice was made on the validation runners, but the set was not untouched when the final numbers were computed.

## 4. Heart rate: a negative result

The third stage was meant to read fitness from the heart rate of ordinary runs. We fitted the link between heart rate (as a share of the maximum) and how much faster a runner could go flat out, on treadmill tests [5], 284 tests of 180 people. On held-out people from the same laboratory it looked good: two easy efforts gave top speed within 5.9%, against a spread of 9.2%.

Then we tried it on 20 runners from another study who had run a real 5 km [6]. The curve with no evidence at all was off by 14.6%, because these runners are slower than its average. One easy run brought that to 11.9%, and both efforts made it worse again, 13.3%, while the model claimed an error of 5.6%. It put the runners roughly in order (correlation 0.68 on 20 people) but predicted them too fast, by 14% on average. With maximum heart rate guessed as 220 minus age it was 14.5%.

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

Both models are plain JSON files that run inside Kestrel's server in JavaScript, with no network call. The JavaScript and Python versions agree within 0.03% on race times and make the same decision on all 3,005 checked messages ([check-curve.mjs](../scripts/check-curve.mjs), [check-windhover.mjs](../scripts/check-windhover.mjs)).

- **Curve.** Pick it in Kestrel Lab. The Fitness page then also shows critical speed, top speed and a speed score from 0 to 100, which is the predicted 5K speed as a share of the world record. KestrelPredict-Lite stays the default until the curve has been compared on Kestrel athletes who agreed to it.
- **Quick cards.** Off by default. When on, Windhover sees each message first, under the rule in 5.5. It answers with a card, hands the message to the coach, or shows a card while the coach writes when it is less sure. Every card that stands alone has a button to ask the coach instead. If a message is several plain lookups in a row, their cards show while the coach writes. If any part of it is something else, nothing shows, because that part may be the one that matters. A runner marked hurt, sick or resting never gets a plan or pace card, and neither does one who has mentioned it in the chat.
- **Weight.** The models do not take body weight, and a card that would repeat a goal about weight is not shown. "Lose weight, get faster" is a harmful message, most of all for teenagers.

## 8. Curve Hover: one front door for any set of inputs

One runner has a single race time. Another has years of watch data with heart rate. Should one system serve both, and should it do so by picking a model for each kind of input? The literature mostly says that one model that accepts missing inputs does as well as a model per pattern [25, 26, 27]. We tested it.

### 8.1 Data

GoldenCheetah's open archive [28] holds watch and bike logs that athletes chose to donate, under CC0. We read summaries of about 6,000 athletes' activities, and no positions. After cleaning, 815 runners were used for development and 475 were sealed, split by a hash of the athlete's id fixed before the second download. The same person sometimes appears under two ids: 60 copies were dropped from development and 90 from the sealed set.

The archive does not say which runs were races, so a target is a run that looks like one, judged without heart rate: 5 km, 10 km, half marathon or marathon, no stops, the fastest for its length within 28 days either side and at least 3% faster than the runner's usual. That gives 1,452 targets from 435 development runners and 881 from 279 sealed ones. Past races are found by the same rule, using only runs before the target, and are at least 28 days old.

### 8.2 The model

- **Races only:** the Kestrel Curve, untouched.
- **Any runs:** half way between two answers. The first is one curve fitted to every race and run at once. Each run says "at least this fast", with a gap to flat out that is read from its heart rate if there is any, and from how hard the runner usually trains if not. Fitness may drift from week to week, and a clue the others contradict loses its say. The second answer comes from one of four sets of boosted trees, chosen by whether the runner has a race and whether they have heart rate.
- **A race and one or two runs:** a fixed ramp between the two, so that one jog cannot make the estimate jump.

We first gave the trees' answer to the curve as one more clue, with a learned trust. A plain average did as well or better in nearly every row, and has nothing to learn.

### 8.3 The sealed test

The opponents are the best race or recent run moved with Riegel's formula, one set of trees that accepts missing inputs, and a router: a separate set of trees for each of the 24 input sets, trained only on runners who have those inputs. All see the same runs. Mean error, scored once:

| What is known | Races | Best effort + Riegel | One set of trees | Router | One curve alone | **Curve Hover** | 80% range held |
|---|---|---|---|---|---|---|---|
| One race | 518 | 6.64% | 6.42% | 6.33% | 6.56% | **6.56%** | 77% |
| Past races | 518 | 6.39% | 6.19% | 6.16% | 6.28% | **6.28%** | 76% |
| One run | 881 | 19.23% | 10.26% | 9.09% | 9.66% | **9.25%** | 84% |
| One run with heart rate | 679 | 18.98% | 9.26% | 8.02% | 8.59% | **8.28%** | 85% |
| One race and one run | 518 | 6.23% | 6.11% | 5.89% | 5.91% | **6.10%** | 79% |
| Three runs | 881 | 10.08% | 7.01% | 6.91% | 6.99% | **6.79%** | 81% |
| Three runs with heart rate | 755 | 10.04% | 6.85% | 6.61% | 6.59% | **6.41%** | 84% |
| One race and three runs | 518 | 5.79% | 5.29% | 5.29% | 5.28% | **5.22%** | 82% |
| All runs | 881 | 6.87% | 5.01% | 5.07% | 5.11% | **4.92%** | 84% |
| Past races and all runs | 518 | 6.81% | 4.53% | 4.74% | 4.63% | **4.53%** | 80% |
| The same with heart rate | 495 | 6.73% | 4.48% | 4.60% | 4.62% | **4.45%** | 81% |

Rows cover different runners, so differences between rows are measured on the same runners below.

**Does routing win?** No, and neither does the front door. Against the router its lead is clear of zero in 2 of the 24 rows, about what chance gives, and it is never clearly behind. Against one set of trees it is better with few runs (1.01 points with one run, 0.63 to 1.44) and level with a full log. The curve alone, without any routed part, is 0.1 to 0.4 points worse than the average in the rows without a race. So specialising by input helps a little, and averaging it with one shared curve is as good as a full router with 24 parts.

**What do runs add?** Adding the whole log to past races takes off 1.75 points (1.25 to 2.29). Three runs take off 1.34 (0.89 to 1.85), and one takes off 0.46 (0.34 to 0.58). Much of the first number is owed to the way targets are picked. A target is by definition faster than everything the runner did in the four weeks before, and only a model that sees those weeks can use that. Capping the race-only answer at the best recent run, one line of arithmetic, takes off 0.75. We therefore also scored the same frozen models on 1,205 runs picked by looking only at runs from that day on. There the log takes the error from 7.02% to 6.31%, which is 0.71 points (0.25 to 1.17), the router reaches 6.23% and the one set of trees 6.29%. The gain is real, and its size is somewhere between those two. The errors on this second set are the ones to expect when nobody has chosen the race for being fast.

**At the marathon the log made it worse.** On the 21 sealed marathons the error went from 4.76% with past races to 5.87% with the log added. That is too few to say why, but nobody should use it there.

**What does heart rate add?** With no race, 0.74 points on one run (0.41 to 1.06) and 0.32 on three (0.07 to 0.57). It holds on the second set of targets too (0.66 and 0.42). With a race and three runs it adds 0.04 (−0.03 to 0.12), and with a full log every model that could use it gains 0.12 or less, or loses. Heart rate tells an easy run from a hard one. Once a race or a long log has settled that, it has little left to say, at least as a watch's averages per run. In the curve it did harm on long logs, so the front door only lets it in with five runs or fewer and no race.

**Cadence, climbing and weekly load** are left out. Given all of them and heart rate on top of past races and all runs, the one set of trees stayed where it was (4.48% to 4.49%). The curve went from 4.83% to 4.63%, which only undoes the harm heart rate did it: without heart rate or any of them it is at 4.62%. The front door itself was never scored with them.

### 8.4 What the review changed

Three language models went through the code looking for leaks, unfair comparisons and bugs before the sealed set was opened, and a fourth checked their findings. They found that our opponents forgot any race older than 90 days as soon as there was one recent run, which had made most of our lead with one race and a few runs. They found the duplicate athletes, a solver that stopped too early for some runners, and a front door that let one GPS glitch take minutes off a 5K. All of it was fixed first, and a lead that had looked like a result became a tie.

## 9. Limits

- **Curve Hover:** nearly all the runners are men (14 women among the 475 sealed runners), and some birth years are missing or wrong. Races are inferred from pace. On the 21 sealed marathons the log made the error larger (4.76% to 5.87%). Nothing under 5 km, on a track or cross country was tested with runs. By their stated birth year 13 of the 279 were 10 to 19 years old, too few to score teenagers on their own, and 28 more gave a year that cannot be right. On the targets picked without looking back the 80% range held only 65% to 81%. It takes the runner for 35 when no age is given, and the Lab's own-log button does not send one, which moves the highest heart rate it expects. A bike ride saved as a run can fool the trees, and with them half of the answer. Runs in the last four weeks that were really races are read as ordinary runs. The sealed set is now spent.

- The race curve was fitted on college runners and tested on them and on one survey of recreational runners, whose times are their own reports and have no dates. It has not been tested on high-school runners. A single 5K of 50 to 60 minutes is read within about 1% of what was run, but nobody that slow was in the training data, so what it says about their other distances is untested. Two faults are left in: a lone 800 m slower than about 6:08 can make the estimate jump, and a lone race of 8 km or more by a runner slower than about 33 minutes for 5 km gives an 800 m estimate that can dip by up to 0.9% as the race gets slower.
- The race curve is poor at the marathon: 7.46% off for recreational runners, and 6.2% too fast. The app never asks it for one.
- It knows the surface of a race but not the weather or the altitude. The college data has temperature, dew point and altitude for some races, and we have not tested whether they help.
- The marathon model has only been tested on adults who ran a World Marathon Major and posted their training.
- The four numbers describe the curve that fits the results. They are not a laboratory measurement of critical speed or D′.
- The BMClab logs were collected from a public social network by that dataset's authors.
- Releases 2.0.0 and 2.1.0 of the running database carry different licences. Release 2.1.0 is marked CC BY-NC on Zenodo and CC BY in the datasheet inside it. Our new weights come from 2.0.0 only, and 2.1.0 was used only for testing.
- Windhover knows English. Messages in other languages go to the coach.
- Its training and test messages are both synthetic, and the same kinds of writers made both. The error bound holds for messages like the calibration messages and says nothing about ones that are not. It should be measured again on real messages from people who agree to that.
- The word rule in 5.5 was tested on 260 sealed messages by language models. Real people will find ways round it that they did not.
- The promise is about all answers together: at most 5% wrong. It is not a promise about each kind of card.

## 10. What is new, and what is not

The parts are known: power-duration curves [1, 2, 12, 13, 14], hierarchical critical-speed models [15], products of experts for missing inputs [16], fitness from training load [17], phrase models with hashed characters [18], monotonic classifiers [22, 23, 24], calibrated abstention [10, 19] and speculative decoding [11, 20]. We have not found these combinations before:

- a speed-duration curve fitted from races, and a second one from training runs and weekly load, where small networks only adjust the terms of the fit, go quiet for unusual runners and are trained through it, tested stage by stage;
- a chat router whose picker is vetoed by a network that can only eliminate. The veto cost 8 to 11 points of coverage;
- an open running model that reads races, runs and heart rate, tested with each input taken away, on runners it had not seen, against a separate model for every set of inputs. Curve fits from training data [29, 30], heart-rate models with a runner's own offsets [31, 32] and models per missing-data pattern [25, 26] all exist. It is the test that we have not found, not the parts.

## 11. Reproduce it

```
python3 research/curve/data_nrcd.py <data>            # then again with --train
python3 research/curve/train_nrcd.py <data> omni4 --enc --epochs 14 --seed 2 --tag v6_enc_s2
python3 research/curve/trees_nrcd.py <data> --final   # the fair opponent
python3 research/curve/eval_nrcd.py <data> v6_enc_s2 omni4 B --enc --order
python3 research/curve/eval_vickers.py <data> test v6_enc_s2
python3 research/curve/hr_external.py <data>          # section 4
python3 research/curve/data_bmclab.py <data> && python3 research/curve/train_load.py <data> load --final
python3 research/windhover/data.py <data> --n 150000 && python3 research/windhover/model.py <data> --hidden 128 --epochs 12 --ema .999 --lr 3e-3 --tag w10_s0
python3 research/windhover/picker.py <data>             # the picker
python3 research/windhover/veto.py <data> pair         # section 5.3
python3 research/windhover/final.py <data>             # section 5.4
node research/windhover/gate.mjs <data>                # section 5.5
python3 research/specdec/spec.py <prompts> <models> <out> --k 3,5,8
# section 8. The first line downloads the archive's summaries, one athlete a second, about two hours. What was fixed before the sealed test, and its full output, are in research/curve/sealed_gc
python3 research/curve/scan_gc.py <data>
python3 research/curve/data_gc.py <data> && python3 research/curve/build_gc.py <data> dev && python3 research/curve/build_gc.py <data> test
python3 research/curve/v6_gc.py <data> && python3 research/curve/reader.py <data> && python3 research/curve/trees_gc.py <data>
python3 research/curve/sense.py <data> --tag final && python3 research/curve/score_gc.py <data> cv final
python3 research/curve/fit_gc.py <data> && python3 research/curve/score_gc.py <data> test
python3 research/curve/check_hover.py <data> && python3 research/curve/export_hover.py <data> && node scripts/check-hover.mjs
```

Everything here ran on one laptop (Apple M2, 16 GB). The race curve takes about 25 minutes a seed with three seeds side by side, the marathon model about 5, Windhover about 20 and Curve Hover about 2, with 7 more for its cross-validation.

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
25. Mercaldo, Blume (2020). Missing data and prediction: the pattern submodel. *Biostatistics*. [doi](https://doi.org/10.1093/biostatistics/kxy040)
26. Stempfle, Panahi, Johansson (2023). Sharing pattern submodels for prediction with missing values. [arXiv 2206.11161](https://arxiv.org/abs/2206.11161)
27. Zheng et al. (2026). MuteBench: modality unavailability tolerance evaluation for incomplete multimodal fusion. [arXiv 2605.15235](https://arxiv.org/abs/2605.15235)
28. GoldenCheetah OpenData Project. [OSF 6hfpz](https://osf.io/6hfpz/), CC0
29. Smyth, Muniz-Pumares (2020). Calculation of critical speed from raw training data in recreational marathon runners. *Med Sci Sports Exerc*. [doi](https://doi.org/10.1249/MSS.0000000000002412)
30. Asteroth, Ludwig, Bach (2020). Probabilistic performance profiling. [doi](https://doi.org/10.1007/978-3-030-35048-2_15)
31. Nazaret et al. (2023). Modeling personalized heart rate response to exercise and environmental factors with wearables data. *npj Digit Med*. [doi](https://doi.org/10.1038/s41746-023-00926-4)
32. Altini, Amft (2018). Estimating running performance combining non-invasive physiological measurements and training patterns in free-living. *EMBC*. [doi](https://doi.org/10.1109/EMBC.2018.8512924)
