param environmentName string
param location string
param openAiLocation string
param resourceToken string
param tags object

param realtimeModelName string
param realtimeModelVersion string
param realtimeDeploymentCapacity int
param transcriptionModelName string
param transcriptionModelVersion string
param transcriptionDeploymentCapacity int
param realtimeVoice string

param principalId string
param webAppName string
@description('Imagem do container; vazia na primeira execução, quando ainda não existe imagem do app')
param webImage string
param minReplicas int
var acrPullRoleId = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
var openAiUserRoleId = '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd' // Cognitive Services OpenAI User

resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: 'log-${resourceToken}'
  location: location
  tags: tags
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

// Identidade usada pelo Container App para baixar a imagem do ACR e para chamar o Azure OpenAI (sem chaves)
resource webIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-web-${resourceToken}'
  location: location
  tags: tags
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: 'cr${replace(environmentName, '-', '')}${resourceToken}'
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: {
    adminUserEnabled: false
  }
}

// O AcrPull precisa existir antes do Container App, senão o provisionamento falha ao puxar a imagem
resource registryPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(registry.id, webIdentity.id, acrPullRoleId)
  scope: registry
  properties: {
    principalId: webIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', acrPullRoleId)
  }
}

resource containerAppsEnvironment 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-${resourceToken}'
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logAnalytics.properties.customerId
        sharedKey: logAnalytics.listKeys().primarySharedKey
      }
    }
    workloadProfiles: [
      {
        name: 'Consumption'
        workloadProfileType: 'Consumption'
      }
    ]
  }
}

resource openAi 'Microsoft.CognitiveServices/accounts@2024-10-01' = {
  name: 'cog-${resourceToken}'
  location: openAiLocation
  tags: tags
  kind: 'OpenAI'
  sku: { name: 'S0' }
  properties: {
    customSubDomainName: 'cog-${resourceToken}'
    disableLocalAuth: true
    publicNetworkAccess: 'Enabled'
    networkAcls: { defaultAction: 'Allow' }
  }
}

resource realtimeDeployment 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = {
  parent: openAi
  name: realtimeModelName
  sku: {
    name: 'GlobalStandard'
    capacity: realtimeDeploymentCapacity
  }
  properties: {
    model: {
      format: 'OpenAI'
      name: realtimeModelName
      version: realtimeModelVersion
    }
    versionUpgradeOption: 'OnceCurrentVersionExpired'
  }
}

// A Azure exige o nome de um deployment de transcrição para gerar o texto da fala do usuário
resource transcriptionDeployment 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = {
  parent: openAi
  name: transcriptionModelName
  dependsOn: [realtimeDeployment] // deployments na mesma conta precisam ser criados um de cada vez
  sku: {
    name: 'GlobalStandard'
    capacity: transcriptionDeploymentCapacity
  }
  properties: {
    model: {
      format: 'OpenAI'
      name: transcriptionModelName
      version: transcriptionModelVersion
    }
    versionUpgradeOption: 'OnceCurrentVersionExpired'
  }
}

resource openAiUserWeb 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(openAi.id, webIdentity.id, openAiUserRoleId)
  scope: openAi
  properties: {
    principalId: webIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', openAiUserRoleId)
  }
}

resource openAiUserDeveloper 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(principalId)) {
  name: guid(openAi.id, principalId, openAiUserRoleId)
  scope: openAi
  properties: {
    principalId: principalId
    principalType: 'User'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', openAiUserRoleId)
  }
}

resource webApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: webAppName
  location: location
  tags: union(tags, { 'azd-service-name': 'web' })
  dependsOn: [registryPull]
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${webIdentity.id}': {} }
  }
  properties: {
    managedEnvironmentId: containerAppsEnvironment.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 3000
        transport: 'auto'
        allowInsecure: false
      }
      registries: [
        {
          server: registry.properties.loginServer
          identity: webIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'main'
          // Na primeira execução ainda não há imagem nossa; o `azd deploy` substitui pela imagem do app
          image: !empty(webImage) ? webImage : 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'
          resources: {
            cpu: json('0.5')
            memory: '1Gi'
          }
          env: [
            { name: 'PORT', value: '3000' }
            { name: 'AZURE_CLIENT_ID', value: webIdentity.properties.clientId }
            { name: 'AZURE_OPENAI_ENDPOINT', value: openAi.properties.endpoint }
            { name: 'AZURE_OPENAI_REALTIME_DEPLOYMENT', value: realtimeDeployment.name }
            { name: 'AZURE_OPENAI_TRANSCRIPTION_DEPLOYMENT', value: transcriptionDeployment.name }
            { name: 'AZURE_OPENAI_REALTIME_VOICE', value: realtimeVoice }
          ]
        }
      ]
      scale: {
        minReplicas: minReplicas
        maxReplicas: 3
      }
    }
  }
}

output openAiEndpoint string = openAi.properties.endpoint
output realtimeDeploymentName string = realtimeDeployment.name
output transcriptionDeploymentName string = transcriptionDeployment.name
output registryLoginServer string = registry.properties.loginServer
output registryName string = registry.name
output containerAppsEnvironmentName string = containerAppsEnvironment.name
output webAppName string = webApp.name
output webUri string = 'https://${webApp.properties.configuration.ingress.fqdn}'
