import type { CollectionConfig, Config, Field } from 'payload'
import { describe, expect, it } from 'vitest'
import { LITELLM_SYNC_TASK_SLUG } from './collections/hooks/sync-litellm-virtual-key'
import { agentPlugin } from './plugin'
import type { AgentPluginConfig } from './types'

const host = { collections: [{ slug: 'media', fields: [] }] } as unknown as Config

function pluginConfig(virtualKeys?: boolean): AgentPluginConfig {
  return {
    runtimeUrl: 'http://agent-runtime:8000',
    runtimeSecret: 'secret',
    getDailyLimit: async () => 1000,
    mediaCollectionSlug: 'media',
    modelCatalog: { gatewayUrl: 'http://litellm:4000', masterKey: 'sk-master', virtualKeys }
  }
}

function fieldNames(fields: Field[]): string[] {
  return fields.flatMap(field => {
    const own = 'name' in field ? [field.name] : []
    const nested = 'fields' in field ? fieldNames(field.fields) : []
    const tabs = 'tabs' in field ? field.tabs.flatMap(tab => fieldNames(tab.fields)) : []
    return [...own, ...nested, ...tabs]
  })
}

function agentsOf(config: Config): CollectionConfig {
  const agents = config.collections?.find(collection => collection.slug === 'agents')
  if (!agents) throw new Error('agents collection not registered')
  return agents
}

describe('agentPlugin virtual keys', () => {
  it('mints LiteLLM virtual keys by default', () => {
    const config = agentPlugin(pluginConfig())(host)
    expect(config.jobs?.tasks?.map(task => task.slug)).toContain(LITELLM_SYNC_TASK_SLUG)
    expect(config.onInit).toBeTypeOf('function')
    expect(fieldNames(agentsOf(config).fields)).toEqual(
      expect.arrayContaining(['litellmVirtualKey', 'maxBudgetUsd', 'rpmLimit'])
    )
    expect(agentsOf(config).hooks?.afterChange).toHaveLength(2)
  })

  it('registers no key, limits, job or startup sync with virtualKeys: false', () => {
    const config = agentPlugin(pluginConfig(false))(host)
    expect(config.jobs).toBeUndefined()
    expect(config.onInit).toBeUndefined()
    const names = fieldNames(agentsOf(config).fields)
    for (const name of ['litellmVirtualKey', 'litellmVirtualKeySyncStatus', 'maxBudgetUsd', 'rpmLimit', 'tpmLimit']) {
      expect(names).not.toContain(name)
    }
    expect(names).toEqual(expect.arrayContaining(['llmModel', 'systemPrompt']))
    expect(agentsOf(config).hooks?.beforeDelete).toEqual([])
    expect(agentsOf(config).hooks?.afterChange).toHaveLength(1)
    expect(agentsOf(config).hooks?.afterDelete).toHaveLength(1)
  })
})
