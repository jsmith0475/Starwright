# The landing autopilot looks at the ground

How "Land here" chooses where to stand a lander, what was checked, and what it still cannot do.

## Why

Until this change the landing autopilot did not look at the ground. It braked out of orbit, stopped
40 m above whatever was under it, and went straight down. Whether the lander was still standing
afterwards depended on where the orbit happened to bring it. Two long test flights had been passing
by that luck. A crew does not get a second try at a landing, so this is a flight-safety fault, and
it was fixed as one.

Flown from 24 points round a low orbit of each of the twelve airless worlds, with the stock Wayfarer
lander (a tall lander that tips over its feet at 13 degrees):

| | Landers still standing, of 288 |
| --- | --- |
| The old autopilot | 212 |
| This one | 288 |

The old program fell over on slopes on every world, and on three of the 288 it flew into rising
ground during the braking burn.

On nine of the 288, all on the two smallest worlds (Nock and Wend), the new one found nothing fit
within the short distance it can cross there, said so, and went to the best ground it had. Those
landers stood as well, because gravity that weak barely pulls a lander over. It pulled up from
rising ground three times. Propellant used is about the same as before on the large worlds and
less on the small ones.

## What you will notice

- **It may wait in orbit.** Engage Land here from orbit and it first works out where a burn begun
  now would bring you down. If the ground there is too steep it says so, stays in orbit under time
  warp, and looks again a little further round, for one orbit at most.
- **The braking burn keeps clear of hills.** The burn is planned so that the whole path, not only its
  end, stays above the ground. If the ground still rises in front of the lander it pulls up: the
  engine points mostly upward until the way ahead is clear.
- **At the hover it looks round and flies across.** It tells you what it found: "the ground here
  slopes 16°: moving 150 m to ground that slopes 3°". It crosses about 25 m up (lower on small
  worlds), stops over the spot, and comes straight down.
- **It warns you when it cannot find a safe place.** "No ground fit to stand on within 400 m: the
  best slopes 9°, this lander's limit is 5°". It gives the reason: too steep, broken ground, or the
  edge of something steeper. It then goes to the least steep ground it found. The
  warning is your cue to take over, or to expect a lander on its side.
- **A booster that cannot reach its pad does the same** with the little propellant it has, over a
  shorter distance.

You can take over at any time with any steering key, as before.

## What "fit to stand on" means

`js/core/landingsite.js` reads the same height field the physics stands the craft on.

**Slope.** Seventeen heights are taken under the lander: the middle, a ring at the footprint radius
and a ring at half of it. The footprint radius is the lander's own (how far its feet stand from its
middle) plus 2 m for a touchdown that is a little off, and never less than 3 m. A plane is fitted to
the seventeen heights by least squares, and its tilt is the slope.

**Roughness.** The largest distance of any of the seventeen heights from that plane. More than
8 % of the footprint radius (32 cm for a 4 m footprint) is not fit: a boulder or the lip of a small
crater under one foot.

**Boulders.** The scattered boulders are solid ([BOULDERS.md](BOULDERS.md)) and are not part of the
terrain heights, so they are asked for separately: `boulder` is the height of the tallest one that
reaches into the footprint. More than 10 cm (`BOULDER_OK`) is not fit.

**The limit.** A lander tips over when the slope passes the angle between its outermost foot and
its centre of mass, `atan(footprint radius / height of the centre of mass)`. It does not arrive
perfectly still, and the downhill leg takes the load first, so the autopilot uses 40 % of that
angle, never more than 6 degrees and never less than 1.5. The number was set by experiment: stock
landers were set down at 1 m/s on real ground of measured slope.

| Lander | Tips over at | Stood on everything up to | Limit used |
| --- | --- | --- | --- |
| Wayfarer lander, on Pell | 13.3° | 6° | 5.3° |
| Pellfarer lander, on Pell | 26.0° | 8° | 6.0° |

**Not on a lip.** The ground three footprints wide round the spot must be no steeper than 1.4 times
the limit and must not be water. A level shelf one metre from a cliff is not chosen.

**Dry.** Open water is never fit. The deck of the landing barge is level by construction and is fit.

## How it chooses

**In orbit (the survey).** The program flies the deorbit burn on paper exactly as it will fly it
(retrograde, easing off as the periapsis comes down), follows the descent orbit to the point where
the braking burn must start, and runs that burn to a stop. That gives the hover point. It then
searches for fit ground within 300 m of that point and of four points 500 m off it, and goes when at
least four of the five have some. The four extra points cover the error of the prediction, which
was measured against the flights: within 150 m on Dray, within 700 m on Pell, within 850 m on Slate.

**At the hover (the choice).** `findSite` tests up to 600 spots on a fixed spiral out to 400 m, or
less if the propellant is short: crossing may use a tenth of what is left. It takes the fit spot
that is nearest, counting flatter ground as nearer. If nothing within 400 m is fit and the
propellant allows, it looks once more out to 1,200 m, and if that finds nothing either, out to
3,600 m. The spiral is fixed, so the same situation always gives the same answer.

**The crossing.** A hovering engine leaned by an angle θ pushes sideways with `g × tan θ` and no
more, so on a small world the lander can only cross slowly. It leans up to 17 degrees (29 where
gravity is under 0.5 m/s²), holds its height above the highest ground on the way, and gives the
crossing up if what is left in the tanks would not see it there and down. It is over the spot when
it is within 0.8 m and stopped, and it then descends as the old program did: upright, drift killed,
committed at 5 m.

**Hillsides on the way.** Five times a second it reads the ground along the line to the spot, as
far ahead as it needs to stop, and a hover height to either side of the first stretch. It flies no
faster towards ground that stands above its feet than it can stop short of, so on a slope it climbs
first and the way opens as it rises. A long climb goes at up to 6 m/s, at a speed gravity alone
would stop in a quarter of what is left of it. A foot that brushes the ground during the crossing
does not shut the engine down; only a touchdown over the chosen spot does. And while the lander
is still lying more than 45 degrees over, as it is when the braking burn ends, the engine gives no
more than would push it sideways as hard as the crossing's own lean does: it comes upright first.

This was added after a fault on Nym (gravity 0.2 m/s², cliffs of 60 degrees and more). The first
version looked at six points ahead and flew on at its cruising speed whatever it saw. Where the
chosen ground was 660 m up a 62 degree slope, it climbed at 2 m/s while flying into the hillside at
5 m/s. The first foot to touch shut the engine down, and the lander skipped and tumbled along the
slope for twenty minutes. Where nothing within 1,200 m was fit, it set down on a 38 degree slope
and slid 1.7 km downhill. Of 32 landings from a 15 km orbit flown without the wait in orbit, 9
skipped, fell or were lost. With the changes all 32 stand after a single touchdown. The running
game then showed one more thing the node flights had not: started from a hover beside the cliff
while lying over towards it, the lander was thrown into the hillside at 7 to 9 m/s by the engine
holding its height as it turned. That is the reason for the last rule above.

## Keeping clear of the ground on the way down

**The plan.** The braking burn is timed from a prediction of where the burn would stop. That
prediction now looks at the ground under the whole of its path, every 40 m when within a kilometre
of the surface, and the burn is timed so that the path stays at least 20 m lower than the hover
height and no lower. The old prediction looked only under the end point, and a burn aimed at a
valley floor beyond a ridge met the ridge.

**The last line.** During the burn the program extends the lander's motion five seconds ahead,
with the push of its engine and of gravity as they are at that moment. If that path comes within
12 m of the ground and the lander is sinking, it pulls up and says so. A pull-up costs propellant
(about 100 to 250 m/s where it was seen), so it is set to act late.

## A fault found on the way

The deorbit burn was meant to wait until the lander had turned to face backwards. The check that
did the waiting compared a direction with itself and always passed, so the engine lit while the
lander was still turning. The burn pushed sideways first, the descent orbit came out a different
shape, and on Dray the fall took 1,720 seconds in place of 960. It is fixed. Landings now use
slightly less propellant on most worlds than before, even with the hover across.

The same check guarded four other burns: the braking burn of this program, the top-up burn of the
climb to orbit, the stand-alone deorbit burn, and the two braking burns of a rendezvous. In all five
the direction was handed over in the very vector the check did its own work in. A second change
closed them all at once by giving the check a vector of its own. The 288 landings, the long test
flights and the dockings came out the same or slightly cheaper.

## Time in hand on the braking burn

A lander with a strong engine over a small world could leave its braking very late. On Dray the
stock lander began from 90 m/s six seconds before the hover, at nine tenths of full throttle:
correct on paper, with a tenth of the engine in hand and no time to use it. The burn is now planned
to last 20 seconds or more where the engine allows. On Dray that is a burn of 16 to 17 seconds at
under half throttle, so more than half the engine is in hand the whole way down. It costs nothing
that can be measured: 115 m/s per landing before and after. Where the engine is the limit (Pell,
Tiv, Cindra and the other heavy worlds) nothing changes.

On Nock and Wend the lander arrives at about 20 m/s and the burn still takes one to three seconds.
The plan will not go below three tenths of full throttle, and at that setting there is nothing more
to spread out.

## What was checked

Run `node tests/verify/run.mjs --only 12` for the independent checks and
`node --test tests/unit/landing_site.test.js` for the unit tests.
`node tests/tools/landing_sweep.mjs bodies=airless n=24` repeats the 288 landings.

- **The slope and roughness measure** against made-up worlds whose slope is a formula, and on real
  ground against a separate 400-point least-squares fit: within 1.2 degrees on 181 smooth spots.
- **"Fit" means the lander stands.** Landers were set down at 1 m/s on spots the search calls fit,
  chosen from the steeper half of what it allows, and stood on every one. Set down on ground at
  twice their tipping angle they fell.
- **The search** against a dense search by the separate fit: every spot it called fit was fit by the
  other measure, and where it found nothing within 200 m the other search found next to nothing.
- **Landings from orbit** on six worlds: all standing, on the ground chosen, within 4 m of the spot,
  never closer than 20 m to the ground at speed.
- **The hover across** against a hand calculation: no flight crossed faster than `g × tan θ`
  allows, and each paid about `g × time` for it, which is what a hover costs.
- **The survey** against the flights, as given above.
- **In the real game**, in Chrome on the project owner's Mac: see the pull request.

## What it does not do

- **It does not see trees or buildings.** It reads the height field and the boulder field: a
  boulder under the footprint makes a site unfit ([BOULDERS.md](BOULDERS.md)). Trees, grass and
  pebbles are not in the physics, so they cannot trip a lander. Buildings are solid but stand
  only at the space centre on Verda, where "Land here" is not offered.
- **It cannot fix a landing with no propellant.** With too little left it comes down where it is
  and says so.
- **It only chooses along the orbit you are on.** It will not change the orbit's plane to reach
  better ground. If a whole orbit passes over nothing it likes, it goes down to look closer and
  warns you.
- **After a pull-up it is somewhere it did not plan to be.** It looks round again from there, out to
  3,600 m if it can. On a mountainside that may still find nothing, and it will say so.
- **On the two smallest worlds (Nock and Wend) it touches down 2 to 3 m from the chosen spot**, not
  within 1 m. A hovering engine has almost nothing to lean with there. The footprint allows for it.
- **Aeroplanes and worlds with air are untouched.** "Land here" is offered only where there is no
  air. The booster's return to its pad or the barge is unchanged; only its landing away from them
  looks at the ground.
