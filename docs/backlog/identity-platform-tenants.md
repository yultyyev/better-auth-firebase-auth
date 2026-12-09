# Identity Platform tenants with a project-level Admin instance

With `checkRevoked` on, the plugin refuses an Identity Platform tenant's token when `firebaseAdminAuth` is a project-level `Auth`. Firebase's revocation check looks the user up through that instance, which doesn't see the tenant's users, so the plugin fails closed. Today an app with tenants has two options: pass a tenant-scoped instance, or set `checkRevoked: false`.

- **Route tenant tokens automatically:** when the instance has no `tenantId`, check the token through `tenantManager().authForTenant(tenant)`. Multi-tenant apps would then work on the default config.
- **Accept a tenant-scoped instance in the types:** `firebaseAdminAuth` is typed `Auth`, so TypeScript users have to cast a `TenantAwareAuth` to follow the README. This gap already exists on `main` for the phone-fallback `getUser` check. Widening the type to `BaseAuth` (or `Auth | TenantAwareAuth`) fixes it, provided the plugin keeps using only `verifyIdToken` and `getUser` on the instance.
