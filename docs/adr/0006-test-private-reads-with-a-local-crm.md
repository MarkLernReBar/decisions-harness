# Test private reads with a local CRM

An operator needs to try an authenticated connector before granting the workspace access to company data. The local trial provides a synthetic CRM with two known snapshots of a deal pipeline. The provider listens on its own ephemeral loopback port and requires a tenant-scoped bearer grant on its deals resource.

The operator authorizes a read from the sandbox console. The workspace service keeps the upstream grant in memory. A path-scoped, HttpOnly browser session identifies the operator’s sandbox. The read adapter has one registered upstream resource and accepts no caller-supplied address or tenant ID. Only a source definition explicitly pointed at the workspace’s own sandbox deals URL may use this session. Reads discovered through another API description continue to omit credentials.

The ordinary connector builder proposes its mapping, saves the approved definition and rereads the deals through the usual workspace flow. Advancing the fixture changes upstream state independently of the connector. Revocation blocks fresh reads. Saved results retain their historical evidence. Restarting the local service discards fixture data and sessions.

A static JSON export would exercise parsing and mapping but leave grant handling and revocation untested. A vendor development tenant will be needed to establish that vendor’s authorization, schema and rate-limit behavior. [Try the local workflow](../../prototype/README.md#try-an-authenticated-crm-connection)
