# Select models on operator tasks

The workspace must complete its first end-to-end operator journey with frontier generative models disabled. Decision and extraction models handle the bulk of the work. Evaluate competing models on representative tasks with the same tools, evidence and outcome checks. Select one or more models according to the measured results.

When a task needs generation, use the smallest, least expensive open model that delivers the required result. Compare outcome quality, time to a usable result and total cost per successful run, including retries. Inkling 2 Mini is a candidate for this comparison. [Thinking Machines model card](https://thinkingmachines.ai/model-card/inkling-2-mini/) · [OpenRouter listing](https://openrouter.ai/thinkingmachines/inkling-2-mini)

On an unfamiliar job, use available skills and actions to identify a credible next step. When the decision models cannot identify one, the small open model can propose a plan that combines existing capabilities. The harness verifies that the proposed operations are available before executing them. Decision and extraction models handle the evidence work, and a verified method can become a skill at the operator’s request.

Evaluate first-time and repeat jobs separately. For each, measure correctness, elapsed time to the first useful finding, and total cost per completed job including unsuccessful attempts. To measure learning, rerun a learned task on fresh inputs with an independently checkable outcome.

Classify runs by who made the substantive judgments. A run remains decision-led when a small model writes the final deliverable from the established findings. A run is mixed when the generative model decides which claims to believe or which accounts to prioritize. Record generative involvement separately, including plan proposals and drafting, so a change of role is visible in evaluation.

Among routes that meet the same correctness requirement, interactive work uses the lowest-cost route that meets the target time to the first useful finding. Scheduled work uses the lowest-cost route that reliably finishes by the operator’s deadline.
