import {
  AdminAddUserToGroupCommand, AdminCreateUserCommand, AdminDeleteUserCommand, AdminDisableUserCommand,
  AdminEnableUserCommand, AdminGetUserCommand, AdminListGroupsForUserCommand, AdminRemoveUserFromGroupCommand,
  AdminUpdateUserAttributesCommand, CognitoIdentityProviderClient, CreateGroupCommand, DeleteGroupCommand,
  GetGroupCommand, UpdateGroupCommand,
} from "@aws-sdk/client-cognito-identity-provider";

const groupPrefix = "workspace-";

export function createCognitoDirectory(config, { db, transaction }, client) {
  const pool = config.COGNITO_USER_POOL_ID;
  if (!pool) return null;
  const provider = client ?? new CognitoIdentityProviderClient({ region: pool.split("_")[0], maxAttempts: 2 });

  async function call(Command, input, ignoredError) {
    try {
      return await provider.send(new Command({ UserPoolId: pool, ...input }), { abortSignal: AbortSignal.timeout(8000) });
    } catch (error) {
      if (error.name !== ignoredError) throw error;
      return null;
    }
  }

  async function lock(scope, key) {
    if (db.dialect === "postgres") {
      await db.prepare("SELECT pg_advisory_xact_lock(hashtext(?), hashtext(?))").get("forms4web-cognito-" + scope, key);
    }
  }

  async function ensureWorkspace(id) {
    await lock("workspace", id);
    const workspace = await db.prepare("SELECT name FROM workspaces WHERE id = ?").get(id);
    const GroupName = groupPrefix + id;
    if (!workspace) {
      await call(DeleteGroupCommand, { GroupName }, "ResourceNotFoundException");
      return null;
    }
    const Description = workspace.name.replace(/\s+/g, " ").replace(/\p{C}/gu, "").trim() || "Forms4Web workspace";
    const result = await call(GetGroupCommand, { GroupName }, "ResourceNotFoundException");
    if (!result) await call(CreateGroupCommand, { GroupName, Description }, "GroupExistsException");
    else if (result.Group.Description !== Description) {
      await call(UpdateGroupCommand, { GroupName, Description });
    }
    return GroupName;
  }

  async function syncUser(Username) {
    await lock("account", Username);
    const account = await db.prepare(`
      SELECT users.email, account_deletions.user_id IS NOT NULL AS pending
      FROM users LEFT JOIN account_deletions ON account_deletions.user_id = users.id WHERE users.id = ?
    `).get(Username);
    if (!account) {
      await call(AdminDeleteUserCommand, { Username }, "UserNotFoundException");
      return;
    }
    const existing = await call(AdminGetUserCommand, { Username }, "UserNotFoundException");
    if (account.pending) {
      if (existing?.Enabled) await call(AdminDisableUserCommand, { Username }, "UserNotFoundException");
      return;
    }

    const UserAttributes = [{ Name: "email", Value: account.email }, { Name: "email_verified", Value: "true" }];
    if (!existing) {
      await call(AdminCreateUserCommand, { Username, UserAttributes, MessageAction: "SUPPRESS" });
    } else {
      if (UserAttributes.some(attribute => !existing.UserAttributes.some(saved =>
        saved.Name === attribute.Name && saved.Value === attribute.Value))) {
        await call(AdminUpdateUserAttributesCommand, { Username, UserAttributes });
      }
      if (!existing.Enabled) await call(AdminEnableUserCommand, { Username });
    }
    const memberships = await db.prepare("SELECT workspace FROM memberships WHERE user_id = ? AND active = 1 ORDER BY workspace").all(Username);
    const current = new Set();
    let NextToken;
    do {
      const page = await call(AdminListGroupsForUserCommand, { Username, NextToken });
      for (const group of page.Groups ?? []) if (group.GroupName.startsWith(groupPrefix)) current.add(group.GroupName);
      NextToken = page.NextToken;
    } while (NextToken);
    const desired = new Set(memberships.map(({ workspace }) => groupPrefix + workspace));
    for (const GroupName of current) {
      if (!desired.has(GroupName)) await call(AdminRemoveUserFromGroupCommand, { Username, GroupName }, "ResourceNotFoundException");
    }
    for (const { workspace } of memberships) {
      if (current.has(groupPrefix + workspace)) continue;
      const GroupName = await ensureWorkspace(workspace);
      if (GroupName) await call(AdminAddUserToGroupCommand, { Username, GroupName });
    }
    await db.prepare(`
      INSERT INTO cognito_accounts (user_id, pool_id) VALUES (?, ?)
      ON CONFLICT (user_id) DO UPDATE SET pool_id = excluded.pool_id
    `).run(Username, pool);
  }

  return {
    async pending(userId) {
      return !await db.prepare("SELECT 1 FROM cognito_accounts WHERE user_id = ? AND pool_id = ?").get(userId, pool);
    },
    workspace(id) {
      return transaction(() => ensureWorkspace(id), { isolation: "read committed" });
    },
    user(id) {
      return transaction(() => syncUser(id), { isolation: "read committed" });
    },
  };
}
