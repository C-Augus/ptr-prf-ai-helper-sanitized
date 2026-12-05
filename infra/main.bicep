// Escopo de grupo de recursos: o RG já existe e as permissões da equipe são concedidas nele
targetScope = 'resourceGroup'

@minLength(1)
@maxLength(64)
@description('Nome do ambiente azd, usado para gerar um hash curto e único nos nomes dos recursos.')
param environmentName string

@minLength(1)
@description('Localização dos recursos de hospedagem (Container Apps, ACR, Log Analytics).')
param location string = resourceGroup().location

@description('Localização do Azure OpenAI. Os modelos gpt-realtime só são oferecidos nestas regiões.')
@allowed([
  'eastus2'
  'swedencentral'
])
param openAiLocation string

param realtimeModelName string
param realtimeModelVersion string
param realtimeDeploymentCapacity int

param transcriptionModelName string
param transcriptionModelVersion string
param transcriptionDeploymentCapacity int

@description('Voz do agente (alloy, ash, ballad, coral, echo, sage, shimmer, verse, marin, cedar).')
param realtimeVoice string

@description('Id do usuário que executa o azd, para acesso local ao Azure OpenAI.')
param principalId string = ''

@description('Usado pelo azd para manter a imagem atual do container em novos provisionamentos.')
param webAppExists bool = false

@description('Réplicas mínimas do Container App. 0 economiza custo mas gera cold start no primeiro acesso.')
param minReplicas int = 1

var resourceToken = toLower(uniqueString(subscription().id, resourceGroup().id, environmentName))
var tags = { 'azd-env-name': environmentName }
var webAppName = 'ca-web-${resourceToken}'

// Consultado aqui (e não no módulo que cria o app) para evitar dependência circular no ARM
resource existingWebApp 'Microsoft.App/containerApps@2024-03-01' existing = if (webAppExists) {
  name: webAppName
}

module resources 'resources.bicep' = {
  name: 'resources'
  params: {
    environmentName: environmentName
    location: location
    openAiLocation: openAiLocation
    resourceToken: resourceToken
    tags: tags
    realtimeModelName: realtimeModelName
    realtimeModelVersion: realtimeModelVersion
    realtimeDeploymentCapacity: realtimeDeploymentCapacity
    transcriptionModelName: transcriptionModelName
    transcriptionModelVersion: transcriptionModelVersion
    transcriptionDeploymentCapacity: transcriptionDeploymentCapacity
    realtimeVoice: realtimeVoice
    principalId: principalId
    webAppName: webAppName
    webImage: webAppExists ? existingWebApp!.properties.template.containers[0].image : ''
    minReplicas: minReplicas
  }
}

output AZURE_LOCATION string = location
output AZURE_TENANT_ID string = tenant().tenantId
output AZURE_RESOURCE_GROUP string = resourceGroup().name

output AZURE_OPENAI_ENDPOINT string = resources.outputs.openAiEndpoint
output AZURE_OPENAI_REALTIME_DEPLOYMENT string = resources.outputs.realtimeDeploymentName
output AZURE_OPENAI_TRANSCRIPTION_DEPLOYMENT string = resources.outputs.transcriptionDeploymentName
output AZURE_OPENAI_REALTIME_VOICE string = realtimeVoice

output AZURE_CONTAINER_REGISTRY_ENDPOINT string = resources.outputs.registryLoginServer
output AZURE_CONTAINER_REGISTRY_NAME string = resources.outputs.registryName
output AZURE_CONTAINER_ENVIRONMENT_NAME string = resources.outputs.containerAppsEnvironmentName
output SERVICE_WEB_NAME string = resources.outputs.webAppName
output WEB_URI string = resources.outputs.webUri
