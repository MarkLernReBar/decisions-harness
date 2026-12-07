# Build connectors and extend the workspace vocabulary

Support integration with unfamiliar tools and systems from the outset. Decision and extraction models participate in creating connectors and determining which workspace primitives the system’s records relate to. The vocabulary starts with concepts such as account and contact and can expand as operators connect systems from other domains.

An operator can use any available combination of CRM, meeting transcripts, email and Slack. Transcript sources may include Fathom, Zoom, Google, Gong or another provider. These are initial use cases for the integration design, and each task can use the relevant sources the operator has connected.

An operator can start discovery with a tool name or URL. The workspace can inspect public documentation to identify available interfaces and prepare a candidate connector. It needs an authorized data source to verify the operations it can actually perform on the operator’s records. A user-supplied export provides a snapshot. A recurring read or write requires a corresponding authorized interface and verification of that operation.

When a source record represents a genuinely different concept, the workspace can introduce a workspace-specific primitive and relate it to existing primitives. For example, three rollouts with separate milestones for one customer can map to three Implementations linked to the same Account. Resolve the meaning from source evidence, ask the operator when it remains ambiguous, and reuse the confirmed mapping for other operators in the same workspace within their access.

From the first release, support APIs, MCP tools, file imports, and permitted browser interactions. Choose a route for the requested operation based on what the service exposes and the operator can access. Browser-only tools can participate while the operator is present. Enable unattended browser work for a particular operation after verifying that it can run repeatedly and detect a changed page or expired session.
