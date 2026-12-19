// Octopus on Azure Container Apps (ADR-0024). Deployed into an existing resource group by
// .github/workflows/ci.yml on every push to main; see docs/DEPLOYMENT.md for the one-time setup.
//
//   web (external ingress, nginx)  ->  api (internal ingress, FastAPI)  ->  PostgreSQL Flexible Server
//   migrate job (same image as api): bootstrap_db.py, then alembic upgrade head
//
// Secrets arrive as @secure() parameters from GitHub secrets and are stored as Container Apps
// secrets; they never appear in deployment outputs.

targetScope = 'resourceGroup'

@description('Azure region; defaults to the resource group region.')
param location string = resourceGroup().location

@description('Short prefix for resource names (lowercase letters and digits).')
@minLength(3)
@maxLength(12)
param prefix string = 'octopus'

@description('API image the app runs, for example myacr.azurecr.io/octopus-api:<sha>.')
param apiImage string

@description('Web image the app runs.')
param webImage string

@description('Image the migrate job runs: the API image being released.')
param migrateImage string

@description('Microsoft Entra tenant for sign-in.')
param tenantId string = subscription().tenantId

@description('Client (application) ID of the Octopus app registration in Entra ID.')
param oidcClientId string

@secure()
@description('Client secret of the Octopus app registration.')
param oidcClientSecret string

@secure()
@description('Session signing secret, at least 32 characters.')
param sessionSecret string

@description('Comma-separated e-mail addresses allowed to create workspaces.')
param workspaceCreators string

@secure()
@description('Anthropic API key for Octopus AI. Empty switches Octopus AI off.')
param anthropicApiKey string = ''

@description('Claude model ID for Octopus AI.')
param anthropicModel string = 'claude-sonnet-5-5'

@description('PostgreSQL administrator login (used only by the migrate job).')
param postgresAdminLogin string = 'octopusadmin'

@secure()
param postgresAdminPassword string

@secure()
param migratorDbPassword string

@secure()
param appDbPassword string

@description('Minimum replicas for the web and API apps. 1 keeps one of each running, so the first visit after a quiet period does not wait for them to start; 0 lets them scale to zero to save cost.')
@minValue(0)
param minReplicas int = 1

var suffix = uniqueString(resourceGroup().id)
var pgName = '${prefix}-pg-${suffix}'
var apiName = '${prefix}-api'
var webName = '${prefix}-web'
var jobName = '${prefix}-migrate'
var aiEnabled = !empty(anthropicApiKey)

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${prefix}-logs-${suffix}'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

// Created by registry.bicep.
resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: '${prefix}-apps'
}

resource acr 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: take('${prefix}${suffix}', 50)
}

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: pgName
  location: location
  sku: { name: 'Standard_B1ms', tier: 'Burstable' }
  properties: {
    version: '17'
    administratorLogin: postgresAdminLogin
    administratorLoginPassword: postgresAdminPassword
    storage: { storageSizeGB: 32, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: 14, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
    network: { publicNetworkAccess: 'Enabled' }
    authConfig: { activeDirectoryAuth: 'Disabled', passwordAuth: 'Enabled' }
  }
}

// Admits Azure-hosted services (any tenant's, not only ours) so the apps can connect without a
// virtual network; TLS and strong passwords still apply. Private networking is in docs/BACKLOG.md.
resource allowAzure 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = {
  parent: postgres
  name: 'AllowAzureServices'
  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }
}

resource env 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: '${prefix}-env'
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
  }
}

var webUrl = 'https://${webName}.${env.properties.defaultDomain}'
var pgHost = postgres.properties.fullyQualifiedDomainName
var registries = [
  {
    server: acr.properties.loginServer
    identity: identity.id
  }
]

// Least privilege: the API gets only what it serves requests with; the migrate job gets the
// migrator and administrator credentials, which the running API never holds.
var apiSecrets = concat(
  [
    { name: 'oidc-client-secret', value: oidcClientSecret }
    { name: 'session-secret', value: sessionSecret }
    { name: 'db-url-app', value: 'postgresql+asyncpg://octopus_app:${appDbPassword}@${pgHost}:5432/octopus?ssl=require' }
  ],
  aiEnabled ? [{ name: 'anthropic-api-key', value: anthropicApiKey }] : []
)

var jobSecrets = [
  { name: 'session-secret', value: sessionSecret }
  { name: 'db-url-migrator', value: 'postgresql+asyncpg://octopus_migrator:${migratorDbPassword}@${pgHost}:5432/octopus?ssl=require' }
  { name: 'pg-admin-password', value: postgresAdminPassword }
  { name: 'migrator-db-password', value: migratorDbPassword }
  { name: 'app-db-password', value: appDbPassword }
]

// Settings both load; prod Settings validation needs these (platform/config.py).
var prodEnv = [
  { name: 'OCTOPUS_ENVIRONMENT', value: 'prod' }
  { name: 'OCTOPUS_APP_BASE_URL', value: webUrl }
  { name: 'OCTOPUS_WEB_BASE_URL', value: webUrl }
  { name: 'OCTOPUS_COOKIE_SECURE', value: 'true' }
  { name: 'OCTOPUS_OIDC_DEV_EMAIL_DOMAIN', value: '' }
  { name: 'OCTOPUS_SESSION_SECRET', secretRef: 'session-secret' }
  { name: 'OCTOPUS_WORKSPACE_CREATORS', value: workspaceCreators }
]

var apiEnv = concat(
  prodEnv,
  [
    { name: 'OCTOPUS_OIDC_DISCOVERY_URL', value: '${environment().authentication.loginEndpoint}${tenantId}/v2.0/.well-known/openid-configuration' }
    { name: 'OCTOPUS_OIDC_CLIENT_ID', value: oidcClientId }
    { name: 'OCTOPUS_OIDC_CLIENT_SECRET', secretRef: 'oidc-client-secret' }
    { name: 'OCTOPUS_DATABASE_URL_APP', secretRef: 'db-url-app' }
    { name: 'OCTOPUS_LLM', value: aiEnabled ? 'anthropic' : 'disabled' }
    { name: 'OCTOPUS_ANTHROPIC_MODEL', value: anthropicModel }
  ],
  aiEnabled ? [{ name: 'OCTOPUS_ANTHROPIC_API_KEY', secretRef: 'anthropic-api-key' }] : []
)

resource api 'Microsoft.App/containerApps@2024-03-01' = {
  name: apiName
  location: location
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }
  properties: {
    managedEnvironmentId: env.id
    configuration: {
      // Internal only: the browser reaches the API through the web app's /api and /auth proxy.
      ingress: { external: false, targetPort: 8000, transport: 'auto' }
      registries: registries
      secrets: apiSecrets
    }
    template: {
      containers: [
        {
          name: 'api'
          image: apiImage
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: apiEnv
          probes: [
            {
              type: 'Liveness'
              httpGet: { path: '/api/v1/health', port: 8000 }
              periodSeconds: 30
            }
            {
              type: 'Readiness'
              httpGet: { path: '/api/v1/health', port: 8000 }
              periodSeconds: 10
            }
          ]
        }
      ]
      scale: { minReplicas: minReplicas, maxReplicas: 3 }
    }
  }
}

resource web 'Microsoft.App/containerApps@2024-03-01' = {
  name: webName
  location: location
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }
  properties: {
    managedEnvironmentId: env.id
    configuration: {
      ingress: { external: true, targetPort: 8080, transport: 'auto', allowInsecure: false }
      registries: registries
    }
    template: {
      containers: [
        {
          name: 'web'
          image: webImage
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: [{ name: 'OCTOPUS_API_URL', value: 'http://${apiName}' }]
        }
      ]
      scale: { minReplicas: minReplicas, maxReplicas: 3 }
    }
  }
}

// Runs before each release: create roles and database if missing, then apply migrations.
resource migrate 'Microsoft.App/jobs@2024-03-01' = {
  name: jobName
  location: location
  identity: { type: 'UserAssigned', userAssignedIdentities: { '${identity.id}': {} } }
  dependsOn: [allowAzure]
  properties: {
    environmentId: env.id
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 900
      replicaRetryLimit: 0
      manualTriggerConfig: { parallelism: 1, replicaCompletionCount: 1 }
      registries: registries
      secrets: jobSecrets
    }
    template: {
      containers: [
        {
          name: 'migrate'
          image: migrateImage
          resources: { cpu: json('0.5'), memory: '1Gi' }
          command: ['sh', '-c', 'python scripts/bootstrap_db.py && alembic upgrade head']
          env: concat(prodEnv, [
            { name: 'OCTOPUS_DATABASE_URL_MIGRATOR', secretRef: 'db-url-migrator' }
            { name: 'PGHOST', value: pgHost }
            { name: 'PGUSER', value: postgresAdminLogin }
            { name: 'PGPASSWORD', secretRef: 'pg-admin-password' }
            { name: 'OCTOPUS_MIGRATOR_DB_PASSWORD', secretRef: 'migrator-db-password' }
            { name: 'OCTOPUS_APP_DB_PASSWORD', secretRef: 'app-db-password' }
          ])
        }
      ]
    }
  }
}

output webUrl string = webUrl
output redirectUri string = '${webUrl}/auth/callback'
output apiName string = api.name
output webName string = web.name
output migrateJobName string = migrate.name
