# Student personality pilot

Use this opt-in deployment only for a fresh sentence-student world. The game reads
`deploy/study/teacher-student-profile.json` and selects its personality overlay
when `PILOT_VARIANT=persona`. The default is the ordinary student.

## When to run the personality pilot

Run the ordinary student first. Review its progress manually 30 minutes after the
game ledger starts. The supervisor stops play at 60 minutes, or earlier if the
lease or another stop condition requires it. The 30-minute review does not pause
the game.

Only select the separate 90-minute personality pilot after confirming that the
ordinary student produced fire in the world. Verify the resulting fire in the
game state or recorded event history. Plans, spoken claims and attempts to light
tinder do not establish success. This is a manual launch decision. Use a fresh
attempt number for the personality world.

- One H200 serves the same FP8 checkpoint, EAGLE draft, chat template and two context budgets.
- Ordinary decisions use one dense route per life. It adds the fixed rank-64 p053 matrix at weight 1
  to the scaled personality matrices on the same frozen A. Only personality weights use the v3 cost
  cap. An all-zero genome uses a shared p053-only route.
- Deliberation and yearly memory use unadapted `base`. They cannot write an unverified result back to the life.
- A valid coefficient vector does not establish that a combined model still performs well. Compare
  traces with the fixed student on the same states before interpreting a change as a personality effect.

## Launch checks

The private controller supplies the student lease modules on `PYTHONPATH`, the immutable p053 pin
and temporary object links. Set `OHOL_TRAITS` to a checkout containing the pinned serving commit
and the ten adapter configurations. It defaults to `~/ohol-traits`. Keep lease files and credentials
outside the checkout. To test without booking a GPU, set `STUDENT_GPU_OPS` to that module directory
and run `python3 -B deploy/gpu/persona/test_persona.py`.

1. Park the reviewed image and verify the selected world, variant and duration. Use a single guarded student lease
   with `MODEL_ALIAS=base`. Invoke `stage_persona_body` for this variant. The gateway remains unavailable
   until isolation and production readiness checks pass. Model and mixer share one authenticated endpoint.
2. Run `persona_identity.py --attempt N` before release. It checks the loaded weights and compares
   first-token distributions on the same held-out prompt across base, p053 and p053 plus personality.
   It leaves one registration named `persona-preflight`.
3. The hosted teacher probe tests the registered model for actions, verifies the two base calls, then
   removes that registration. A failed check prevents the game from starting.
4. Compare each live decision with its recorded life registration. Recompute the draws from the logged
   seeds, mother and adult population at birth. Report latencies at comparable numbers of active players.
   Treat lives still too young at shutdown as censored when estimating survival.
