// Role assignments on the shared storage account (in the mcp-platform resource group), scoped to
// this app's own container and tables only. Deployed as a module into that resource group.
targetScope = 'resourceGroup'

param storageAccountName string
param containerName string
param tableNames array

@description('Principal ID of the collector Function\'s identity: writes the snapshot and history.')
param writerPrincipalId string

@description('Principal ID of the MCP web app\'s identity: reads them.')
param readerPrincipalId string

var roles = {
  blobDataContributor: 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
  blobDataReader: '2a2b9908-6ea1-4ae2-8e65-a410df84e7d1'
  tableDataContributor: '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
  tableDataReader: '76199698-9eea-4c19-bc75-cec21354c6b6'
}

resource account 'Microsoft.Storage/storageAccounts@2023-05-01' existing = {
  name: storageAccountName

  resource blobService 'blobServices' existing = {
    name: 'default'

    resource container 'containers' existing = {
      name: containerName
    }
  }

  resource tableService 'tableServices' existing = {
    name: 'default'
  }
}

resource tables 'Microsoft.Storage/storageAccounts/tableServices/tables@2023-05-01' existing = [
  for name in tableNames: {
    parent: account::tableService
    name: name
  }
]

resource writerBlobs 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(account::blobService::container.id, writerPrincipalId, roles.blobDataContributor)
  scope: account::blobService::container
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobDataContributor)
    principalId: writerPrincipalId
    principalType: 'ServicePrincipal'
  }
}

resource readerBlobs 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(account::blobService::container.id, readerPrincipalId, roles.blobDataReader)
  scope: account::blobService::container
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobDataReader)
    principalId: readerPrincipalId
    principalType: 'ServicePrincipal'
  }
}

resource writerTables 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for (name, i) in tableNames: {
    name: guid(tables[i].id, writerPrincipalId, roles.tableDataContributor)
    scope: tables[i]
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.tableDataContributor)
      principalId: writerPrincipalId
      principalType: 'ServicePrincipal'
    }
  }
]

resource readerTables 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for (name, i) in tableNames: {
    name: guid(tables[i].id, readerPrincipalId, roles.tableDataReader)
    scope: tables[i]
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.tableDataReader)
      principalId: readerPrincipalId
      principalType: 'ServicePrincipal'
    }
  }
]
