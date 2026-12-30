# PlanCraft 3D: the planning engine

This is the part of PlanCraft 3D that designs the house. Give it a plot size, road side, floors, rooms, parking and budget, and it returns three floor plans to compare: Budget, Space Saver and Comfort.

It's plain JavaScript with no dependencies, no server and no paid API.

## Try it

You need [Node.js](https://nodejs.org).

```bash
node example.js
```

The example plans a 30 x 40 ft east-facing plot with 2 floors, 3 bedrooms and a car porch. It takes about 15 seconds. Part of the output:

```
Budget: 1382 sq ft built-up, about Rs 28.2 lakh, score 76/100
  Ground floor
    Living + dining    3.92 x 4.40 m
    Kitchen            3.15 x 3.17 m
    Pooja              1.45 x 1.30 m
    Staircase          1.95 x 4.62 m
    Car porch          2.70 x 4.40 m
```

## How it works

1. **Room list:** turns the brief into the rooms each floor needs.
2. **Layout search:** keeps cutting the floor into rectangles and uses simulated annealing to find a good arrangement. Walls have real thickness, so rooms can't overlap.
3. **Rules and scoring:** marks a layout down for rooms you can't reach, missing daylight, poor shapes and long plumbing runs. Vastu is optional.
4. **Details:** places doors, windows and furniture.
5. **Check:** re-tests the finished plan from its drawn geometry and rejects it if any rule is broken.

It also works out material quantities and a cost estimate.

| File | What it holds |
|:--|:--|
| `engine.js` | The planner |
| `config.js` | Room sizes, setbacks, door and window sizes, and rates |
| `example.js` | A sample plot you can edit |

## What's not here yet

The website around this engine, with its form, 3D walkthrough and PDF drawings, isn't in this repository yet.

## Limits

These are concept plans, not construction drawings. The setbacks are placeholders and the rates are Bengaluru estimates from December 2026. Check your local bye-laws, and get a licensed architect or engineer to review a plan before you build from it.

Built with AI coding tools.
