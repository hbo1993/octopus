# Deploying Octopus to Azure

Every push to `main` runs the tests and, when they pass, deploys to Azure Container Apps in your
resource group (`.github/workflows/ci.yml`, decision in [ADR-0024](decisions/0024-azure-container-apps-deployment.md)).
Pull requests run the tests only.

```
browser ─▶ octopus-web (nginx, public HTTPS) ─▶ /api, /auth ─▶ octopus-api (internal) ─▶ PostgreSQL 17
                                                              octopus-migrate job (before each release)
```

What one deployment does:

1. Creates or updates the container registry (`infra/azure/registry.bicep`).
2. Builds the API and web images and pushes them, tagged with the commit SHA.
3. Creates or updates everything else (`infra/azure/main.bicep`): PostgreSQL Flexible Server,
   the Container Apps environment, the two apps and the migrate job. The apps keep their current
   images for now.
4. Runs the migrate job: it creates the database and roles if they are missing
   (`apps/api/scripts/bootstrap_db.py`), then runs `alembic upgrade head`.
5. Switches the apps to the new images, then checks `/api/v1/health` through the public URL.

If the migrations fail, the apps stay on the previous release.

## One-time setup

First check your access (read-only, changes nothing):

```bash
scripts/azure-preflight.sh <your-resource-group>
```

You need the Azure CLI (`az login`) with Owner, or Contributor plus User Access Administrator,
on the resource group, permission to create app registrations in Entra ID, and the GitHub CLI
(`gh auth login`).

```bash
RG=<your-resource-group>
REPO=hbo1993/octopus
SUB=$(az account show --query id -o tsv)
TENANT=$(az account show --query tenantId -o tsv)
RG_ID=$(az group show -n "$RG" --query id -o tsv)

# 1. Resource providers used by the templates (once per subscription).
for p in Microsoft.App Microsoft.ContainerRegistry Microsoft.DBforPostgreSQL \
         Microsoft.OperationalInsights Microsoft.ManagedIdentity; do
  az provider register -n "$p"
done
```

### 2. Let GitHub Actions deploy, without a stored Azure secret

GitHub signs in with a federated credential that trusts only this repository's `production`
environment, which only the `main` branch deploys to.

```bash
# The braces matter: zsh reads "$REPO:e..." as a modifier and garbles the subject.
SUBJECT="repo:${REPO}:environment:production"
DEPLOY_ID=$(az ad app create --display-name "Octopus GitHub deploy" --query appId -o tsv)
az ad sp create --id "$DEPLOY_ID" -o none
az ad app federated-credential create --id "$DEPLOY_ID" --parameters "{
  \"name\": \"github-production\",
  \"issuer\": \"https://token.actions.githubusercontent.com\",
  \"subject\": \"$SUBJECT\",
  \"audiences\": [\"api://AzureADTokenExchange\"]
}"
# Deploy into the resource group.
az role assignment create --assignee "$DEPLOY_ID" --role Contributor --scope "$RG_ID" -o none
# Let it grant one role only: AcrPull (registry pull) to service principals, i.e. the apps' identity.
ACRPULL=7f951dda-4ed3-4680-a7ca-43fe172d538d
az role assignment create --assignee "$DEPLOY_ID" \
  --role "Role Based Access Control Administrator" --scope "$RG_ID" -o none \
  --condition-version 2.0 --condition "((!(ActionMatches{'Microsoft.Authorization/roleAssignments/write'})) OR (@Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {$ACRPULL} AND @Request[Microsoft.Authorization/roleAssignments:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'})) AND ((!(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'})) OR (@Resource[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {$ACRPULL}))"
```

If the first deployment fails at **Azure login** with `AADSTS700213 ... assertion subject
'repo:owner@123/octopus@456:environment:production'`, GitHub identifies this repository by numeric
IDs. Add a credential with exactly the subject the error shows:

```bash
az ad app federated-credential create --id "$DEPLOY_ID" --parameters '{
  "name": "github-production-ids", "issuer": "https://token.actions.githubusercontent.com",
  "subject": "<subject from the error>", "audiences": ["api://AzureADTokenExchange"]}'
```

Anything merged to `main` runs with these rights, so protect `main`: require a pull request
review before merging (Settings → Branches), or add required reviewers to the `production`
environment (each deployment then waits for an approval).

### 3. Sign-in with Microsoft Entra ID

```bash
SIGNIN_ID=$(az ad app create --display-name "Octopus" --sign-in-audience AzureADMyOrg \
  --query appId -o tsv)
# Octopus needs a verified e-mail address: ask Entra for the email claim and xms_edov
# (the tenant has verified the address's domain), and upn for accounts without a mailbox.
az ad app update --id "$SIGNIN_ID" --optional-claims '{
  "idToken": [{"name": "email", "essential": false}, {"name": "xms_edov", "essential": false},
              {"name": "upn", "essential": false}]
}'
SIGNIN_SECRET=$(az ad app credential reset --id "$SIGNIN_ID" --display-name github \
  --years 1 --query password -o tsv)
```

Users sign in with their work account and need an e-mail address in Entra ID (users with a
mailbox have one). Only people matching `OCTOPUS_WORKSPACE_CREATORS` (exact addresses, or a whole
domain such as `*@unit8.co`) can create workspaces; everyone else needs to be added to a workspace
by its administrator. A domain entry is safe here because sign-in only accepts an address whose
domain your tenant has verified.

### 4. GitHub environment, variables and secrets

```bash
gh api -X PUT "repos/$REPO/environments/production" \
  -F 'deployment_branch_policy[protected_branches]=false' \
  -F 'deployment_branch_policy[custom_branch_policies]=true' >/dev/null
gh api -X POST "repos/$REPO/environments/production/deployment-branch-policies" \
  -f name=main -f type=branch >/dev/null

set_var() { gh variable set "$1" --env production --body "$2" -R "$REPO"; }
set_secret() { gh secret set "$1" --env production --body "$2" -R "$REPO"; }

set_var AZURE_CLIENT_ID "$DEPLOY_ID"
set_var AZURE_TENANT_ID "$TENANT"
set_var AZURE_SUBSCRIPTION_ID "$SUB"
set_var AZURE_RESOURCE_GROUP "$RG"
set_var OCTOPUS_OIDC_CLIENT_ID "$SIGNIN_ID"
# Who can create workspaces: e-mail addresses and/or whole domains as *@domain.
set_var OCTOPUS_WORKSPACE_CREATORS "*@unit8.co"
# Optional: another Claude model ID (default claude-sonnet-5-5).
# set_var OCTOPUS_ANTHROPIC_MODEL claude-sonnet-5-5

set_secret OCTOPUS_OIDC_CLIENT_SECRET "$SIGNIN_SECRET"
set_secret OCTOPUS_SESSION_SECRET "$(openssl rand -hex 32)"
set_secret POSTGRES_ADMIN_PASSWORD "$(openssl rand -hex 32)"
set_secret OCTOPUS_MIGRATOR_DB_PASSWORD "$(openssl rand -hex 32)"
set_secret OCTOPUS_APP_DB_PASSWORD "$(openssl rand -hex 32)"
set_secret OCTOPUS_ANTHROPIC_API_KEY "<your Anthropic API key>"   # or leave unset: Octopus AI off
```

Use hex passwords as above: the database passwords are placed in connection URLs.

### 5. First deployment

Deployments stay off until you switch them on (a repository variable, so the deploy job can check
it before it starts):

```bash
gh variable set OCTOPUS_DEPLOY --body true -R "$REPO"
```

Then push to `main`, or run the **CI** workflow by hand (Actions → CI → Run workflow). The first run
takes about 15 minutes, mostly creating the PostgreSQL server. Its summary shows the app URL and
the sign-in redirect URI. Add that URI to the sign-in app registration once:

```bash
az ad app update --id "$SIGNIN_ID" --web-redirect-uris "https://octopus-web.<domain>/auth/callback"
```

Then open the app URL and sign in.

## Day to day

- **Deploy:** merge to `main`. The workflow summary shows the URL and the commit deployed.
- **Logs:** Azure portal → the resource group → `octopus-api` (or `octopus-web`, `octopus-migrate`)
  → Log stream, or Monitoring → Logs.
- **Change a setting or secret:** update the GitHub variable or secret, then rerun the workflow.
  Database passwords can be rotated the same way: the migrate job sets the new passwords.
  The job sends the role passwords to PostgreSQL in `ALTER ROLE` statements, so keep statement
  logging (`log_statement`) at `none` or `mod` and pgaudit off for DDL.
- **Roll back:** revert the commit on `main`. Migrations only move forward, so a rollback that
  needs an older schema needs a new migration instead.
- **Octopus AI:** with `OCTOPUS_ANTHROPIC_API_KEY` set, the content of a workspace is sent to
  Anthropic when someone uses Octopus AI or a Claude import in it (ADR-0023).

## Cost and limits of this first setup

- One replica of the web app and of the API is always running (`minReplicas = 1` in
  `infra/azure/main.bicep`), so the first visit after a quiet period doesn't wait for them to
  start. This has a small always-on cost; set it to 0 to let them scale to zero instead.
- PostgreSQL runs on the smallest burstable size (B1ms, 32 GB, 14 days of backups). Its firewall
  admits only Azure-hosted services, but that means any Azure customer's services, not only yours:
  access still needs TLS and the strong passwords above. Private networking (a virtual network for
  the apps and the database) closes this and is the first item in `docs/BACKLOG.md`, with a custom
  domain, a staging environment and Key Vault.
