# Data model: users, groups, devices, applications

This page describes how the four authorization subjects relate, which
invariants the database enforces, and how a request decides what it may read.
It complements the [security model](security.md), which covers credentials,
sessions, and transport assumptions.

## Diagram

```
users ──┐
        │  group_memberships (role: group_admin | member | viewer, active)
        ▼
    user_groups ──┬──> devices                 (devices.group_id, one group per device)
                  │        └──> recording_files, events, transfer tickets
                  │
                  └──> open_platform_applications
                              ├──> application_permission_grants
                              ├──> application_credentials
                              ├──> application_collaborators (user × application × role)
                              ├──> oauth_clients / oauth_access_tokens
                              └──> event_endpoints (webhooks)
```

Recordings do **not** carry an authorization group. Every read joins
`recording_files.device_id -> devices.group_id`, so moving a device between
groups moves its recordings with it and nothing can hold a stale snapshot.

## Tables and invariants

| Table | Key columns | Invariant |
|---|---|---|
| `users` | `role` = `system_admin` \| `user`, `disabled_at` | Unique normalized username |
| `user_groups` | `status` = `active` \| `archived` | Archive requires the group to have no devices |
| `group_memberships` | `user_id`, `group_id`, `role`, `active` | One active membership per user; one active `group_admin` per group |
| `devices` | `group_id` (NOT NULL), `ownership_epoch`, `credential_epoch` | A device belongs to exactly one group |
| `device_credentials` | `device_id`, `credential_epoch`, `status`, `revoked_at` | One active credential per device and epoch |
| `recording_files` | `device_id`, `credential_epoch`, `status` | Authorization is derived from the device, never stored |
| `events` | `device_id`, `owner_group_id`, `ownership_epoch` | The group and epoch are frozen at emit time |
| `open_platform_applications` | `group_id`, `channels_json`, `status` | An application belongs to exactly one group |
| `application_collaborators` | `application_id`, `user_id`, `role` | Per-application roles, independent of group membership |

`group_memberships` is the only many-to-many table. Its two partial unique
indexes are what make the rest of the model simple:

```sql
CREATE UNIQUE INDEX one_active_membership_per_user ON group_memberships(user_id) WHERE active = 1;
CREATE UNIQUE INDEX one_active_group_admin        ON group_memberships(group_id) WHERE active = 1 AND role = 'group_admin';
```

Consequences worth knowing before changing them:

- A user belongs to **one** group at a time. "Several groups per user" is a
  schema change, not a query change.
- A group has exactly **one** Group Admin, which is why transferring that role is
  an explicit, audited operation rather than an edit.
- Archiving a group deactivates its memberships and revokes their sessions; it
  refuses while devices still belong to it (`GROUP_HAS_DEVICES`).

## Roles and what they may do

| Role | Scope |
|---|---|
| `system_admin` | Every group (`groupId` may be `null`). Users, groups, storage, backups, firmware repository, remote MCP. |
| `group_admin` | One group: devices, recordings, members, applications. |
| `member` | One group: devices and recordings; application work is bounded by `application_collaborators`. |
| `viewer` | One group, read-only, and only the scopes in `GROUP_VIEWER_SCOPES`. |

`@voicecan/access-control` centralizes the checks:

```ts
requireGroup(context)                  // no membership -> AccessDeniedError
requireGroupAdmin(context, groupId)    // system_admin passes; otherwise same group + group_admin
sqlGroupGuard(context)                 // list queries gain `d.group_id = ?` (or `1 = 1`)
requireScope(context, scope)           // viewer may only hold GROUP_VIEWER_SCOPES
```

A Group viewer may read `devices:read`, `commands:read`, `recordings:read`,
`files:read`, `recordings:download_link:create`, and `events:read`. Anything else
is refused even when an application grants it.

## Cross-group access is a 404, not a 403

An identifier outside the caller's group is indistinguishable from a missing
one. Routes call `requireDevice` / `sqlGroupGuard` and throw `AccessDeniedError`,
which the error handler renders as `404 NOT_FOUND`. This is a deliberate rule:
the API must not confirm that an object exists elsewhere.

## Epochs: why moving or rebinding a device is safe

| Field | Bumped when | Effect |
|---|---|---|
| `devices.ownership_epoch` | A device is transferred to another group | Events, recordings, and tickets keep the epoch they were created with, so pre-transfer rows cannot surface in the new group |
| `devices.credential_epoch` | A device is rebound or released and rebound | Older credentials and every upload ticket from that epoch are rejected |

Transfer runs in two steps and is audited:

```
POST /api/v1/devices/{id}/transfer-preview   -> impact counts + confirmation token
PUT  /api/v1/devices/{id}/group              -> reason + token, bumps ownership_epoch
```

The target group must exist and be active; the caller must be a System Admin.

## Applications sit inside a group

An `open_platform_application` is created in one group and can only reach that
group's devices and recordings. Its capabilities come from three independent
layers:

1. **Channels** — `rest`, `mcp_stdio`, `mcp_remote`, `webhook`. A channel that is
   not enabled cannot be used at all.
2. **Permission grants** — the scopes the application may ever hold.
3. **Credentials / OAuth grants** — the subset actually issued, with an expiry,
   rotation, and an allowed-IP list for local stdio tokens.

Users outside the application's group can still work with it through
`application_collaborators` (`owner`, `developer`, `viewer`). That grant is
per-application and does not move the device or the recording.

MCP remote sessions add one more subject: an OAuth grant issued to a client,
bound to the application, the group, and an audience (`resource`). See
[MCP server](mcp-server.md).

## Reading the model from a request

1. `resolveAccess` turns the caller into an `AccessContext`
   (`actorType`, `isSystemAdmin`, `groupId`, `membershipRole`, `scopes`).
2. The route asks for a group or a device; both pass through
   `requireGroup` / `requireDevice`.
3. A device lookup resolves `devices.group_id`, which becomes the authorization
   filter for its recordings, events, and commands.
4. `sqlGroupGuard` appends that filter to list queries; single-object routes
   throw `AccessDeniedError` instead.

## Related documentation

- [Security model](security.md) — credentials, sessions, storage, webhooks.
- [Open Platform](open-platform.md) — applications, permissions, and credentials.
- [MCP server](mcp-server.md) — remote agents and OAuth consent.
- [Operations runbook](operations-runbook.md) — backups, restore, and transfers.
