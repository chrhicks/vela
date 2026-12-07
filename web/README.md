# Vela's web app

The night at the rig, on a phone outside and a desktop inside. It replaces the single-file night page in `src/page/`.

## Routes

Each route serves one moment of the night.

| Route | Moment | Built for |
|---|---|---|
| `/launch` | Setting up at the rig | A phone, one step at a time |
| `/` | The run | A desktop second monitor, then a phone |
| `/controls` | Something needs correcting | Either |
| `/frame/<number>`, `/stack` | Judging a picture by eye | Either |
| `/review` | Seeing whether Claude calls each frame obstructed | Either |
| `/horizon?target=ID` | Seeing when a target clears the trees tonight | A desktop, scrolling sideways on a phone |

## Where things are

- `src/App.tsx`: the routes.
- `src/routes/<route>/`: one folder per route, with its pages, the components only it uses, and its stub values.
- `src/components/`: the pieces every route shares, each one `.tsx` file and one CSS module: `Page`, `PageHeader`, `Caption`, `Facts`, `Readings`, `Readout`, `StatusLine`, `Statement`, `Alert`, `Log`, `Chart`, `Picture`, `Choices`, `Field`, `ActionLink`, `ActionButton`, `PillLink`.
- `src/styles/tokens.css`: the colours, type sizes and spacing. Components use these variables and no literal colours.
- `src/stub/`: the sky picture and series the stubbed screens draw.

## State of the build

Every screen is drawn. Real data reaches the page through `src/rig/`: the service's event stream folded into a store by the reducers in `state/`. On real data now: the run page's header, latest frame, rig line (readings, guiding, flip) and trend charts; the link banners (no connection, rig silent); and on `/launch` the set-up checklist, bring-up, alignment, the filter question and autofocus, with their commands sent to `POST /commands`.

The target picker asks the service: `GET /targets/best-placed` with nothing typed, `GET /targets?q=` for a search, `GET /target?id=` for the chosen target (with `at` set to dusk while the best-placed list is placed at dusk, so the list and the panel agree), `GET /sky` for the header and `GET /remembered` for the last exposure and count and the camera angle (`src/rig/targets.ts`), each again every minute. Start sends `startTarget` with the chosen exposure and count and the Cooler row's setting (the target's remembered setpoint, from its facts' `lastCooler`, else `controls.coolerCelsius`, or Off); the service then sets the cooler, homes, stops guiding, slews and centres, focuses, guides and starts the run, and `/` lists those steps (`StartView.tsx`) until the run is capturing. Its sky picture is cut in the browser from the sky survey's tiles (`state/sky-cut.ts` finds, for each pixel of a 7° field, the tile and the pixel in it; `sky-picture.ts` loads the tiles from `/sky-tiles/` and draws), with the camera's frame over it to scale, turned and placed as it would be.

The rest still reads a `stub.ts` beside its page, shaped like what the stream will give, so wiring it changes the source and leaves the components alone: the capture checks and the starting and night-over views, the ready step on `/launch` and `/controls`.

The frame inspect view (`/frame/N`, `routes/inspect/FrameInspector.tsx`) shows the Nth kept frame of the run: its preview with a box to place by a click or a drag, that box at one screen pixel a camera pixel, and nine crops at the same scale from the corners, the edges and the centre. The crops come from `GET /frame-crop`, cut from the camera's file with the preview's brightness curves; `GET /frame-shape` gives the frame's size in camera pixels, and `state/crop-box.ts` works out each box.

The stack inspect view (`/stack`) is the same `routes/inspect/Inspector.tsx` over tonight's latest stack: `GET /stack-picture` for the whole, `GET /stack-crop` for each box and `GET /stack-shape` for its size. A stack pixel is a 2 × 2 colour superpixel binned again by the preview's `bin`, so 100 % on the stack is coarser than 100 % on a frame. Each crop address carries the stack's frame count, so a new frame brings new crops.

## /launch

Six steps, one address each, on a phone: `set-up` (the checklist), `bring-up` (the rig setting itself to the rig file), `align` (polar alignment), `filter`, `focus` (autofocus) and `ready` (the verdict). Polar alignment starts only from the tap on `ALIGN`.

## / (the run)

One address whose content follows the run: no run, the target picker (`READY`), the first-frames check (`LEAVE THE SCREEN`), capturing, capturing with an alert, and the night over (`READY TO CARRY IN`). On a desktop it is three columns to glance at; on a phone the same pieces are one column in a different order, with one picture and a switch between the latest frame and the stack. `routes/run/layout.module.css` holds both arrangements. While capturing, the header's Refocus and Re-guide pause the run, fix focus or guiding, and carry the same run on, with no stop and no new start.

The picker (`routes/run/picker/`) lists what is best placed now, all of it or only what is hinted for dual band, the most cited or the largest first, with how much of the frame's width each target spans; it filters as you type on any of a target's names, and shows the chosen target with the camera's frame drawn over it. Two things are set there, the exposure and when the run stops; the end time is worked out from them (`ends-by.ts`). A Horizon row above it says when the chosen target drops behind the horizon at its azimuth tonight ("behind the trees from 01:20") or, when it is below now and rises over it before the dark ends, when it clears ("behind the trees now, clears at 22:40"); where the line it crosses is the flat up line it says "below 30°" instead, and for a target that has not yet risen above the true horizon, "below the horizon now". Nothing is shown for a target that is up, or not up, all night. It reads the target's placement (`state/behind-trees.ts`), so it agrees with the list, and Start refuses nothing because of it. The chosen target is in the address (`&target=`), so on a phone the list and the chosen target are two screens.

Amber appears only in the alert and on the readings it concerns, so a page with no amber is a night that needs nothing.

## /horizon

One target's night from `GET /horizon-night` (`routes/horizon/`, the arithmetic in `state/horizon-view.ts`): a header with the target, the night, the dark hours and the nights of the sweeps the trees came from; a facts row (clears, clear for, highest, flip with what it was predicted from, ends); and a chart of azimuth against altitude with the mapped tree line filled, the target's path solid while it is dark and above the line and dashed otherwise, an hour tick for each whole hour of the answer's zone, the meridian, and a NOW dot from the service's clock while now is inside the night. Under the chart a time slider runs from dusk to dawn of the answer: a readout of the selected time in the answer's zone with the target's altitude and whether it is clear, and if not why (twilight, behind the trees, under the flat line, below the horizon); Play, which steps through the night at `playMinutesPerSecond` and stops at the end; Back to now while now is inside the night, otherwise a jump to the start of darkness; an hour track; and a dark lane and a target clear lane. The arrow keys move the selected time `stepMinutes` and, with Shift, `bigStepMinutes` (`state/horizon-slider.ts`, with the Play pace). The selected time starts at now when now is inside the night, else at the start of the first clear spell, else at dark, and the chart marks it on the path (hollow when the target is not clear) apart from the NOW dot. A chip row above the chart turns layers on and off (`state/horizon-layers.ts` lists the layers, their chips and which are on when the page opens, setting `onAtStart`; the page holds the set). Chip B, Clouds, is on at the start: the page asks `GET /forecast` for the same instant as the night (`rig/forecast.ts`, the arithmetic in `state/horizon-clouds.ts`), greys the path in the hours at or above the answer's `cloudyPercent` and labels each cloudy stretch under the path ("Clouds 03 to 05 · forecast"), adds a Clouds lane to the slider (an hour's bar is fainter or stronger with its cover; an hour with no forecast is a dashed line, never an empty bar) and the cover at the selected time to the readout ("Cloud 75%" or "Cloud unknown"). The chip row says which sources the hours came from and how old each answer is, and that a refresh is failing when it is. The facts row has Forecast clear beside Clear for: the clear spell less its cloudy hours, with the time that has no forecast in its note; Clear for stays darkness and trees only, and Forecast clear stays when the chip is off. Chip E, Moon, is on at the start: a dotted path of the Moon's altitude and azimuth over the night, its disc with a glow sized by the lit fraction at the selected time while it is up, labelled with its lit percent and its angle from the target at that time (worked out from the two points in the sky), a Moon up lane in the slider, and a Moon fact (lit percent and when it sets, rises or is up or down all night; the fact stays when the chip is off). Where there is no horizon file, or a bin has no edge, the up line is drawn dotted and labelled with the flat altitude assumed. The refusals (`no-site`, `no-night`, `unknown-target`, `malformed`) are one plain line. Start opens the picker's panel for the target (`/?target=ID`), where the exposure, framing, filter and cooler are chosen; Other target opens the picker, whose panel links back here.

## /frame/<number> and /stack

Clicking the latest frame or the stack on the run page opens it for judging the stars by eye: the whole picture with a box that follows a click, that box at 100 %, and nine crops at 100 % from the corners, edges and centre, since stars are often fine in the middle and stretched in one corner. A frame links to the one before and after it; the stack is a quick one for inspection, not a finished image.

## /review

Tonight's frames as the models judged them, newest first (`routes/review/`, on real data from `state/review.ts`). A strip across the top marks every frame per model, oldest first: a tall amber mark for obstructed, a short one for clear, an outline for a failed answer; hovering gives the time, the verdict, the confidence and the hazard, and a mark links to its frame below. Each frame shows its preview and, for each model, the verdict (obstructed or clear) and confidence first, then the hazard, a "Mapped line: Behind the trees" row when the model said obstructed and some of the frame sat below the mapped horizon line (an answer with no line stays the open question), and the one sentence, with the time it took and its tokens, or the typed reason it failed. The capturing page shows the newest frame's verdicts under the stats (`LatestReview`) with a link here. Report only; nothing here acts on the rig.

## /controls

Every operation on the rig, by itself, in seven areas: mount, guiding, focus, camera, dew heater, calibration and system. Each area shows the true state first and its actions under it (`routes/controls/areas.tsx`). On a desktop all seven are on one page. A phone cannot fit them, so there `/controls` is the list of areas with one line of state each and `/controls/<area>` opens one, where the mount's nudge becomes a four-key pad; a desktop draws the whole page at either address. Whether the shut-down question is open is in the address (`?ask=shut-down`).

Nothing asks "are you sure?" and nothing is disabled during a run. The one exception is `SHUT DOWN RIG PC`: it sits apart in the header, quieter than the rest, and asks once, because the PC's power button is outside.

## The look

Black ground with one warm colour (`--ember`), and a brighter one (`--amber`) reserved for what needs attention. JetBrains Mono for readings and short capitalised codes, Inter for other words. No boxes or rules: spacing and type carry the structure. The fonts are bundled, so the page fetches nothing from outside.

## Commands

```sh
pnpm install
pnpm --dir web dev
pnpm --dir web build
pnpm --dir web typecheck
```

## Looking at it on thuban

`deploy/web-preview.sh [--commit REF]` builds the app in its own checkout (`~/dev/personal/vela-web-preview`, a clone of this repo) and serves it with the user unit `deploy/vela-web-preview.service` on `127.0.0.1:8794`. It is separate from the `vela` service, so building or restarting it never touches the rig. Run it again to show a newer commit. It goes away when the service under `src/` serves the built app itself.
