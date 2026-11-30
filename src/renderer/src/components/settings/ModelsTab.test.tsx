import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ModelRegistryView } from '@shared/types'
import { useModelsStore } from '../../stores/models-store'
import { installFakeApi } from '../../test/fake-api'
import { ModelsTab } from './ModelsTab'

function view(over: Partial<ModelRegistryView> = {}): ModelRegistryView {
  return {
    endpoints: [{ id: 'end_0000000000', name: 'Mock (offline)', kind: 'mock', baseUrl: 'mock://local', options: {}, hasKey: false }],
    models: [
      { id: 'mdl_000000000a', endpointId: 'end_0000000000', modelId: 'mock-text', label: 'Mock text', capabilities: ['text', 'vision'], params: {}, maxReferenceImages: 4 },
      { id: 'mdl_000000000b', endpointId: 'end_0000000000', modelId: 'mock-image', label: 'Mock image', capabilities: ['image-gen', 'image-edit'], params: {}, maxReferenceImages: 4 },
      { id: 'mdl_000000000c', endpointId: 'end_0000000000', modelId: 'text-only', label: 'Text only', capabilities: ['text'], params: {}, maxReferenceImages: 4 }
    ],
    roles: { agent: 'mdl_000000000a', image: 'mdl_000000000b' },
    effectiveRoles: { agent: 'mdl_000000000a', panelChat: 'mdl_000000000a', vision: null, review: null, image: 'mdl_000000000b', imageEdit: 'mdl_000000000b' },
    ...over
  }
}

beforeEach(() => {
  useModelsStore.setState({ view: view() })
})

describe('ModelsTab', () => {
  it('adds an endpoint from a preset and stores key write-only', async () => {
    const { calls } = installFakeApi({
      'models:addEndpoint': (req: { name: string; kind: string; baseUrl: string }) => ({ id: 'end_1111111111', options: {}, ...req }),
      'models:setApiKey': () => undefined,
      'models:addModel': (req: { endpointId: string; modelId: string; label: string }) => ({
        id: 'mdl_1111111111',
        params: {},
        maxReferenceImages: 4,
        capabilities: ['text'],
        ...req
      }),
      'models:get': () => view()
    })
    render(<ModelsTab />)
    await userEvent.click(screen.getByRole('button', { name: 'Add endpoint' }))
    await userEvent.selectOptions(screen.getByLabelText('Preset'), 'Anthropic')
    expect(screen.getByLabelText('Base URL')).toHaveValue('https://api.anthropic.com')
    const key = screen.getByLabelText('API key')
    expect(key).toHaveAttribute('type', 'password')
    expect(key).toHaveValue('')
    await userEvent.type(key, 'sk-ant-SECRET')
    await userEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))
    await waitFor(() => expect(calls.some((c) => c.channel === 'models:setApiKey')).toBe(true))
    const channels = calls.map((c) => c.channel)
    expect(channels.indexOf('models:addEndpoint')).toBeLessThan(channels.indexOf('models:setApiKey'))
    expect(calls.find((c) => c.channel === 'models:addEndpoint')?.req).toMatchObject({ kind: 'anthropic', baseUrl: 'https://api.anthropic.com' })
    expect(calls.find((c) => c.channel === 'models:setApiKey')?.req).toEqual({ endpointId: 'end_1111111111', key: 'sk-ant-SECRET' })
    // The suggested models are added after the key.
    await waitFor(() => expect(calls.filter((c) => c.channel === 'models:addModel')).toHaveLength(3))
    expect(calls.filter((c) => c.channel === 'models:addModel').map((c) => (c.req as { modelId: string }).modelId)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5'
    ])
  })

  it('role selects only offer capable models', () => {
    installFakeApi({})
    render(<ModelsTab />)
    const options = (label: string): string => within(screen.getByLabelText(label)).getAllByRole('option').map((o) => o.textContent ?? '').join('|')
    expect(options('image role')).toContain('Mock image')
    expect(options('image role')).not.toContain('Text only')
    expect(options('image role')).not.toContain('Mock text')
    expect(options('vision role')).toContain('Mock text')
    expect(options('vision role')).not.toContain('Text only')
    expect(options('agent role')).toContain('Text only')
  })

  it('shows which roles were cleared on removal', async () => {
    installFakeApi({ 'models:removeModel': () => ({ clearedRoles: ['agent'] }), 'models:get': () => view() })
    render(<ModelsTab />)
    const row = screen.getByTestId('model-row-mdl_000000000a')
    await userEvent.click(within(row).getByRole('button', { name: 'Remove' }))
    expect(await screen.findByText('Unassigned roles: agent')).toBeInTheDocument()
  })

  it('says under Max reference images what happens to a panel over it', async () => {
    installFakeApi({})
    render(<ModelsTab />)
    await userEvent.click(within(screen.getByTestId('model-row-mdl_000000000b')).getByRole('button', { name: 'Edit' }))
    const field = within(screen.getByRole('form', { name: 'Edit model' })).getByLabelText('Max reference images')
    expect(field).toHaveValue('4')
    expect(field).toHaveAccessibleDescription(
      "The most images sent with one request. When drawing a panel needs more, character sheets are stitched onto one image, each under the character's name, and whatever still does not fit is left out."
    )
  })

  it('saves a lower Max reference images for the model', async () => {
    const { calls } = installFakeApi({
      'models:updateModel': (req: { id: string; patch: object }) => ({ ...view().models[1], ...req.patch }),
      'models:get': () => view()
    })
    render(<ModelsTab />)
    await userEvent.click(within(screen.getByTestId('model-row-mdl_000000000b')).getByRole('button', { name: 'Edit' }))
    const form = screen.getByRole('form', { name: 'Edit model' })
    await userEvent.clear(within(form).getByLabelText('Max reference images'))
    await userEvent.type(within(form).getByLabelText('Max reference images'), '2')
    await userEvent.click(within(form).getByRole('button', { name: 'Save model' }))
    await waitFor(() => expect(calls.some((c) => c.channel === 'models:updateModel')).toBe(true))
    expect(calls.find((c) => c.channel === 'models:updateModel')?.req).toMatchObject({ id: 'mdl_000000000b', patch: { maxReferenceImages: 2 } })
  })

  it('reports a model test result', async () => {
    installFakeApi({ 'models:test': () => ({ ok: false, message: 'bad key' }) })
    render(<ModelsTab />)
    await userEvent.click(within(screen.getByTestId('model-row-mdl_000000000a')).getByRole('button', { name: 'Test' }))
    expect(await screen.findByText(/bad key/)).toBeInTheDocument()
  })

  describe('editing an endpoint', () => {
    const anthropic = { id: 'end_2222222222', name: 'Anthropic', kind: 'anthropic' as const, baseUrl: 'https://api.anthropic.com', options: {}, hasKey: true }
    const openai = { id: 'end_3333333333', name: 'OpenAI', kind: 'openai' as const, baseUrl: 'https://api.openai.com/v1', options: {}, hasKey: false }

    beforeEach(() => {
      useModelsStore.setState({ view: view({ endpoints: [...view().endpoints, anthropic, openai] }) })
    })

    it('saves the name, base URL and the refusal-fallback switch, which is on unless turned off', async () => {
      const { calls } = installFakeApi({
        'models:updateEndpoint': (req: { id: string; patch: object }) => ({ endpoint: { ...anthropic, ...req.patch }, keyCleared: false }),
        'models:get': () => view({ endpoints: [anthropic, openai] })
      })
      render(<ModelsTab />)
      await userEvent.click(within(screen.getByTestId('endpoint-end_2222222222')).getByRole('button', { name: 'Edit endpoint' }))
      const form = screen.getByRole('form', { name: 'Edit endpoint' })
      const fallback = within(form).getByLabelText('Server-side refusal fallback')
      expect(fallback).toBeChecked()
      expect(within(form).getByLabelText('Base URL')).toHaveValue('https://api.anthropic.com')
      await userEvent.clear(within(form).getByLabelText('Name'))
      await userEvent.type(within(form).getByLabelText('Name'), 'Claude direct')
      await userEvent.click(fallback)
      await userEvent.click(within(form).getByRole('button', { name: 'Save endpoint' }))
      await waitFor(() => expect(calls.some((c) => c.channel === 'models:updateEndpoint')).toBe(true))
      expect(calls.find((c) => c.channel === 'models:updateEndpoint')?.req).toEqual({
        id: 'end_2222222222',
        patch: { name: 'Claude direct', baseUrl: 'https://api.anthropic.com', options: { serverSideFallback: false } }
      })
      await waitFor(() => expect(screen.queryByRole('form', { name: 'Edit endpoint' })).not.toBeInTheDocument())
    })

    it('tells the user when the key was cleared because the host changed', async () => {
      installFakeApi({
        'models:updateEndpoint': () => ({ endpoint: { ...anthropic, baseUrl: 'https://proxy.example.com' }, keyCleared: true }),
        'models:get': () => view({ endpoints: [{ ...anthropic, hasKey: false }] })
      })
      render(<ModelsTab />)
      await userEvent.click(within(screen.getByTestId('endpoint-end_2222222222')).getByRole('button', { name: 'Edit endpoint' }))
      const url = within(screen.getByRole('form', { name: 'Edit endpoint' })).getByLabelText('Base URL')
      await userEvent.clear(url)
      await userEvent.type(url, 'https://proxy.example.com')
      await userEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))
      expect(await screen.findByText('Key cleared because the host changed')).toBeInTheDocument()
    })

    async function editTimeout(endpointId: string, text: string) {
      await userEvent.click(within(screen.getByTestId(`endpoint-${endpointId}`)).getByRole('button', { name: 'Edit endpoint' }))
      const form = screen.getByRole('form', { name: 'Edit endpoint' })
      const field = within(form).getByLabelText('Image and check timeout (seconds)')
      await userEvent.clear(field)
      if (text !== '') await userEvent.type(field, text)
      await userEvent.click(within(form).getByRole('button', { name: 'Save endpoint' }))
    }

    it('saves an image and check timeout for an endpoint of any kind', async () => {
      const { calls } = installFakeApi({
        'models:updateEndpoint': (req: { id: string; patch: object }) => ({ endpoint: { ...openai, ...req.patch }, keyCleared: false }),
        'models:get': () => view({ endpoints: [anthropic, openai] })
      })
      render(<ModelsTab />)
      await editTimeout('end_3333333333', '600')
      await waitFor(() => expect(calls.some((c) => c.channel === 'models:updateEndpoint')).toBe(true))
      expect(calls.find((c) => c.channel === 'models:updateEndpoint')?.req).toEqual({
        id: 'end_3333333333',
        patch: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', options: { timeoutSeconds: 600 } }
      })
    })

    it('keeps the refusal fallback when only the timeout changes', async () => {
      const { calls } = installFakeApi({
        'models:updateEndpoint': (req: { id: string; patch: object }) => ({ endpoint: { ...anthropic, ...req.patch }, keyCleared: false }),
        'models:get': () => view({ endpoints: [anthropic, openai] })
      })
      useModelsStore.setState({ view: view({ endpoints: [...view().endpoints, { ...anthropic, options: { serverSideFallback: false } }, openai] }) })
      render(<ModelsTab />)
      await editTimeout('end_2222222222', '300')
      await waitFor(() => expect(calls.some((c) => c.channel === 'models:updateEndpoint')).toBe(true))
      expect(calls.find((c) => c.channel === 'models:updateEndpoint')?.req).toMatchObject({ patch: { options: { serverSideFallback: false, timeoutSeconds: 300 } } })
    })

    it('an empty timeout goes back to the default', async () => {
      const slow = { ...openai, options: { timeoutSeconds: 600 } }
      const { calls } = installFakeApi({
        'models:updateEndpoint': (req: { id: string; patch: object }) => ({ endpoint: { ...slow, ...req.patch }, keyCleared: false }),
        'models:get': () => view({ endpoints: [anthropic, openai] })
      })
      useModelsStore.setState({ view: view({ endpoints: [...view().endpoints, anthropic, slow] }) })
      render(<ModelsTab />)
      await userEvent.click(within(screen.getByTestId('endpoint-end_3333333333')).getByRole('button', { name: 'Edit endpoint' }))
      expect(within(screen.getByRole('form', { name: 'Edit endpoint' })).getByLabelText('Image and check timeout (seconds)')).toHaveValue('600')
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      await editTimeout('end_3333333333', '')
      await waitFor(() => expect(calls.some((c) => c.channel === 'models:updateEndpoint')).toBe(true))
      const patch = (calls.find((c) => c.channel === 'models:updateEndpoint')?.req as { patch: { options: object } }).patch
      expect(Object.keys(patch.options)).toEqual([])
    })

    it('refuses a timeout outside 10 to 3600 seconds without saving', async () => {
      const { calls } = installFakeApi({})
      render(<ModelsTab />)
      await editTimeout('end_3333333333', '600000')
      expect(await screen.findByRole('alert')).toHaveTextContent('Timeout must be a whole number of seconds from 10 to 3600, or empty for the default (180).')
      expect(calls.some((c) => c.channel === 'models:updateEndpoint')).toBe(false)
    })

    it('offers the fallback switch only for anthropic endpoints', async () => {
      installFakeApi({})
      render(<ModelsTab />)
      await userEvent.click(within(screen.getByTestId('endpoint-end_3333333333')).getByRole('button', { name: 'Edit endpoint' }))
      const form = screen.getByRole('form', { name: 'Edit endpoint' })
      expect(within(form).queryByLabelText('Server-side refusal fallback')).not.toBeInTheDocument()
      expect(within(screen.getByTestId('endpoint-end_0000000000')).queryByRole('button', { name: 'Edit endpoint' })).not.toBeInTheDocument()
    })
  })
})
