# vessel

A top-down game for desktop browsers, set in the Divine War of the Yara world. The player is a god's chosen, a vessel: leading followers and an army, they destroy the rival altar and gather the district's echoes before those run out. A match lasts 5 to 10 minutes. The game is simulated in 2D and drawn in 3D.

The project is at the design and prototype stage. Nothing here is a playable game yet.

What the gameplay docs describe is the demo we are building now, not the final direction of the game. The long-term technical direction is in [docs/tech-direction.md](docs/tech-direction.md), which has not been changed to match the demo.

## Where things are

| What | Where |
|---|---|
| Gameplay design (draft, in Traditional Chinese) | [docs/game-design/](docs/game-design/README.md) |
| Happy paths: the steps a player takes, in order | [docs/game-design/happy-paths.md](docs/game-design/happy-paths.md) |
| World-building for the Divine War | [docs/world-building/](docs/world-building/README.md) |
| Technical direction: stack, performance rules, measured limits | [docs/tech-direction.md](docs/tech-direction.md) |
| Prototype plan and results | [docs/prototype-plan.md](docs/prototype-plan.md), [prototype/](prototype/) |

The design and world-building docs can also be read as one page at <https://skymiku39.github.io/vessel-docs/>.

## What we are doing now

1. The gameplay is laid out as happy paths, so the steps a player takes are in order.
2. The first test scene is step 4 of the newcomer's path: following the army into the first wave of enemies, with automatic attacks and the player only moving.
3. Each of us builds a screen prototype of that scene and adjusts it until it shows what we expect from the scene.
4. This round checks the pace of a match. Progression outside a match is left for later.

The current state of the design is in [docs/game-design/README.md](docs/game-design/README.md).
