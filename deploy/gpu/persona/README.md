# Student personality pilot

Use this opt-in deployment only for a fresh sentence-student world. The game reads
`deploy/study/teacher-student-profile.json` and selects its personality overlay
when `PILOT_VARIANT=persona`. The default is the ordinary student.

## Parallel pilot

The ordinary student runs on the original pilot host. The separate
`artificial-selection-persona` host accepts only personality attempt 6.
Set `EXPECTED_PERSONA_MACHINE_ID` to the assigned ID before booting it.
Each colony needs its own world volume, inference host and watchdog.

Review each colony 30 minutes after its own game ledger starts. Baseline
attempts from 7 onward have a 120-minute limit, measured from that start.
The personality pilot retains its 90-minute limit.
Verify fire from actual world changes. Plans, speech and tools do not
establish success.

## Model routes

- One H200 serves the same FP8 checkpoint, EAGLE draft, chat template and two context budgets.
- Ordinary decisions use one dense route per life. It adds the fixed rank-64 p053 matrix at weight 1
  to the scaled personality matrices on the same frozen A. Only personality weights use the v3 cost
  cap. An all-zero genome uses a shared p053-only route.
- New personality runs send deliberation to that same registered life model. Yearly memory uses
  unadapted `base`. The fixed student and the original personality attempt 6 used `base` for both.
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
3. The hosted teacher probe tests the registered model for actions and streamed deliberation, verifies
   annual memory on `base`, then removes that registration. A failed check prevents the game from starting.
4. Compare each live decision and completed deliberation with its recorded life registration. Recompute the draws from the logged
   seeds, mother and adult population at birth. Report latencies at comparable numbers of active players.
   Treat lives still too young at shutdown as censored when estimating survival.
