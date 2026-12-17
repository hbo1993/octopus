#!/usr/bin/env bash
# Read-only check before the one-time Azure setup in docs/DEPLOYMENT.md.
# Usage: scripts/azure-preflight.sh <resource-group> [owner/repo]
# It changes nothing: it only reads your Azure and GitHub permissions and prints what is missing.
set -uo pipefail

RG="${1:-}"
REPO="${2:-hbo1993/octopus}"
if [[ -z "$RG" ]]; then
  echo "Usage: $0 <resource-group> [owner/repo]"; exit 2
fi

ok() { printf '  \033[32m✓\033[0m %s\n' "$*"; }
bad() { printf '  \033[31m✗\033[0m %s\n' "$*"; FAILED=1; }
warn() { printf '  \033[33m!\033[0m %s\n' "$*"; }
FAILED=0

echo "1. Tools"
if command -v az >/dev/null; then ok "Azure CLI installed"; else bad "Azure CLI missing: brew install azure-cli"; fi
if command -v gh >/dev/null; then ok "GitHub CLI installed"; else bad "GitHub CLI missing: brew install gh"; fi
command -v az >/dev/null || { echo; echo "Install the Azure CLI, then run this again."; exit 1; }

echo "2. Azure sign-in"
if ! az account show -o none 2>/dev/null; then
  bad "Not signed in: run az login"; echo; exit 1
fi
SUB_NAME=$(az account show --query name -o tsv)
SUB_ID=$(az account show --query id -o tsv)
USER_NAME=$(az account show --query user.name -o tsv)
ok "Signed in as $USER_NAME, subscription \"$SUB_NAME\" ($SUB_ID)"

echo "3. Resource group"
if RG_ID=$(az group show -n "$RG" --query id -o tsv 2>/dev/null); then
  ok "Found $RG in $(az group show -n "$RG" --query location -o tsv)"
else
  bad "Resource group $RG not found in this subscription (wrong subscription? az account set -s <id>)"
  echo; exit 1
fi

echo "4. Your roles on the resource group"
ME=$(az ad signed-in-user show --query id -o tsv 2>/dev/null || true)
ROLES=""
if [[ -n "$ME" ]]; then
  ROLES=$(az role assignment list --assignee "$ME" --scope "$RG_ID" --include-inherited \
    --include-groups --query "[].roleDefinitionName" -o tsv 2>/dev/null | sort -u)
fi
if [[ -z "$ROLES" ]]; then
  warn "Could not list your roles (none found, or roles come through a group this check can't see)"
else
  while read -r r; do echo "    - $r"; done <<<"$ROLES"
fi
has() { grep -qx "$1" <<<"$ROLES"; }
if has Owner; then
  ok "Owner: you can deploy and grant roles"
else
  if has Contributor; then ok "Contributor: you can create resources"; else bad "Need Owner, or Contributor plus a role-granting role, on $RG"; fi
  if has "User Access Administrator" || has "Role Based Access Control Administrator"; then
    ok "You can grant roles (needed for the GitHub deploy identity)"
  else
    bad "Need User Access Administrator or Role Based Access Control Administrator on $RG to grant the deploy identity its roles"
  fi
fi

echo "5. Resource providers (registering them needs rights on the subscription)"
for p in Microsoft.App Microsoft.ContainerRegistry Microsoft.DBforPostgreSQL \
         Microsoft.OperationalInsights Microsoft.ManagedIdentity; do
  state=$(az provider show -n "$p" --query registrationState -o tsv 2>/dev/null || echo Unknown)
  if [[ "$state" == "Registered" ]]; then ok "$p registered"
  else warn "$p is $state: run az provider register -n $p (or ask a subscription owner)"; fi
done

echo "6. Microsoft Entra ID (app registrations for sign-in and for GitHub)"
ALLOWED=$(az rest --method get --url "https://graph.microsoft.com/v1.0/policies/authorizationPolicy" \
  --query "defaultUserRolePermissions.allowedToCreateApps" -o tsv 2>/dev/null || echo unknown)
DIRROLES=$(az rest --method get --url "https://graph.microsoft.com/v1.0/me/memberOf" \
  --query "value[?\"@odata.type\"=='#microsoft.graph.directoryRole'].displayName" -o tsv 2>/dev/null || true)
if [[ "$ALLOWED" == "true" ]]; then
  ok "Users in your tenant may create app registrations"
elif grep -Eq "Application Administrator|Cloud Application Administrator|Global Administrator" <<<"$DIRROLES"; then
  ok "You have an Entra role that can create app registrations"
else
  bad "You may not be able to create app registrations (policy: $ALLOWED). Ask an Entra admin to create them, or to grant you Application Developer"
fi

echo "7. GitHub"
if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
  PERM=$(gh repo view "$REPO" --json viewerPermission -q .viewerPermission 2>/dev/null || echo none)
  if [[ "$PERM" == "ADMIN" ]]; then ok "Admin on $REPO (can create the environment, variables and secrets)"
  else bad "Your permission on $REPO is $PERM; admin is needed for environments and secrets"; fi
else
  bad "GitHub CLI not signed in: run gh auth login"
fi

echo
if [[ "$FAILED" == "0" ]]; then echo "All set: continue with docs/DEPLOYMENT.md, step 1."
else echo "Fix the items marked ✗ (or ask whoever administers them), then run this again."; fi
exit "$FAILED"
