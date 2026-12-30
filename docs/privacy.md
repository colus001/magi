# What leaves your device

This describes the software's data flows. Operators of hosted instances must
publish their own contact, retention, deletion and privacy terms. Check those
terms and the providers' terms before sending sensitive material.

| Feature              | Data flow and controls                                                                                                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local server         | SQLite, files and credentials live on the machine running the server. There is one local owner. Anyone with network access to the API may access that owner's data. Restrict access and protect backups.                                                                                                      |
| Cloud                | The selected server authenticates with Firebase, stores owner-scoped conversations in PostgreSQL, stores attachments separately, and decrypts encrypted provider credentials during use. The operator controls the host and backups. Conversations are not end-to-end encrypted.                              |
| Model calls          | Selected history, applicable instructions, saved preferences, relevant files, tool outputs and generated requests can reach the selected provider. Switching models can send previous context to another provider. Title generation and multi-model review can make additional calls.                         |
| Search and memory    | Literal search can return excerpts from other chats on the same account to the model. Automatic memory is on by default. Review or delete entries in Settings → Instructions. Turning it off pauses use and saving; it does not erase existing entries. Deleting an entry cannot retract prior transmissions. |
| Web and Desktop      | Search services see queries. Websites see requested URLs and the fetching host's IP. Connecting Desktop to Cloud can route reads and isolated browser actions through that computer, including requests initiated on other devices. Disconnect Desktop to stop future delegation.                             |
| MCP                  | Tool discovery and arguments go to the connected service. Authorized reads and OpenFolio publication previews can send data before approval. Review the service, permissions and outgoing arguments. Disconnecting does not delete third-party data.                                                          |
| Archives and logging | Archive transfer is explicit. Treat exports as sensitive even though configured credentials are excluded. Server errors and optional diagnostics may contain personal or conversation data. Do not attach raw logs or archives to issues.                                                                     |

Browser settings and cached app files may remain on the device. Mobile refresh
credentials use OS secure storage. Local provider and MCP credentials are private
files, not encrypted by Magi. Use disk encryption and individual OS accounts.
No project analytics service is required to chat. Hosting, identity, update,
model and other third-party services may retain their own logs.

See [local data](../README.md#local-data), [export and restore](../README.md#export-and-restore)
and [diagnostics](../README.md#model-switching-and-diagnostics). Delete unwanted
conversations and memories on each relevant server. For hosted account deletion,
backups or access requests, contact that server's operator.
