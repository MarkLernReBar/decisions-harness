# Use Vercel UI SDK for the workspace and agent-created artifacts

The operator needs one environment in which to investigate a result and keep working with it. Build the workspace with Vercel UI SDK and give the workspace agent the ability to use that SDK when it creates artifacts. The SDK provides composable interaction behaviors and a bridge through which an agent can inspect component state and invoke exposed actions. [Upstream project](https://github.com/vercel-labs/ui) · [Agent bridge](https://ui-sdk.dev/docs/agents/connect-an-agent)

From the first version, the agent can design a layout for the task at hand. It composes existing components first and can use a small open model to author a custom UI SDK component when the operator needs a new interaction.

Live artifacts such as watchlists reflect changes in their sources. A finished brief preserves the values and supporting evidence used in that revision. The operator can inspect changes and refresh the brief to create a new revision while retaining the earlier one.

When new source evidence changes a fact used in active work, the workspace proactively surfaces the changed fact, its source and the affected assumption together. The operator can revise the affected brief while retaining its previous revision.
