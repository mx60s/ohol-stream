# Student personality pilot

## Deployment status

This image can start only personality 10 on its dedicated machine. Preserve
the existing baseline deployment and use the original receipts for historical
comparisons. The controller must verify that 14 has closed and been reviewed
before proceeding. Baseline 14 and personality 10 each run up to 30 minutes
from ledger start with `TRACE_LOOP_INTERVENTION=actions` and compression off.
Only qualifying stalled ordinary requests hide earlier action rationales.
The public read-only list covers 6, 8 and 10. Owner Stop targets 10 alone.

## Model routes

- One H200 serves the same FP8 checkpoint, EAGLE draft, chat template and two context budgets.
- Ordinary decisions use one dense route per life. It adds the fixed rank-64 p053 matrix at weight 1
  to the scaled personality matrices on the same frozen A. Only personality weights use the v3 cost
  cap. An all-zero genome uses a shared p053-only route.
- New personality runs send deliberation to that same registered life model. Yearly memory uses
  unadapted `base`. The fixed student and the original personality attempt 6 used `base` for both.
- A valid coefficient vector does not establish that a combined model still performs well. Compare
  traces with the fixed student on the same states before interpreting a change as a personality effect.

## Personality strength

Attempt 10 keeps the founder genotypes and inheritance rules from attempt 8. Each life draws
new environmental noise from its run-specific life ID, so even founders can express different traits.
In this pilot, per-life noise SD is 0.02 and inherited mutation SD is 0.06. The shared
defaults remain 0.25 and 0.13 respectively. These pilot values target a median Euclidean
distance near 0.15 between mother and child in expressed five-trait space. They place
no fixed limit on individual differences. The maternal and adult-mean weights are unchanged.
The controller derives `v3-2026-12-05-x0.60` from the pinned v3 spec, reducing each pole’s floor
and multiplier and the total cost cap by the same factor. The cap moves from 4.5 to 2.7.
For identical coefficients, each personality weight is 60% of its original v3 value, including
when the cap binds or the floors alone exceed it. The mixer then adds p053 at 1.0.
Attempt 8 used 85% of v3. Attempt 10 retains 60/85 of each matched personality weight.

The persona profile overrides the version and SHA-256 in `shared.env`. Verify both on mixer
health and each registration. Compare applied weights with the original spec evaluated on
the same coefficients. The log reader continues to show the unscaled expressed traits.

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

## Future inheritance settings

Personality profiles starting at attempt 15 keep the same six founder directions
and use a per-trait founder SD of 0.25. Each child inherits 97% of the mother's
genotype plus 1% of the living adult mean. The remaining 2% pulls toward zero.
Mutation SD stays 0.06 and each life adds independent noise with SD 0.02.
The scaling recipe, per-trait bounds, combined cap and trace weights stay fixed.
This is a profile change for a future deployment. Attempt 10's launch identity
and the read-only archive still refer to the original configuration.

For a neutral lineage near a centered adult mean, mutation alone balances a
mother coefficient of 0.97 at an approximate long-run per-trait SD of
`0.06 / sqrt(1 - 0.97²) = 0.247`. The equal-family regression test runs the real
genome sampler. Unequal birth counts and family loss still reduce diversity
inside a small living population. No traits influence reproduction in the test.
