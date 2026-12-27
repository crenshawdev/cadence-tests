import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import { register } from '../hooks/panel'

const PANE = {
  plugin: 'cadence', component: 'Pane', requestId: 'ask', surface: 'terminal',
  props: { title: 'Orders', isFocused: true, bodyColumns: 70, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

const SIZE = { name: 'Size', ask: 'How many orders per page?', choices: ['Fifty', 'A hundred'], reasons: 'Fifty loads fast.', downside: 'More pages to click.' }
const FORMAT = { name: 'Format', ask: 'Which file format?', choices: ['CSV', 'JSON'], reasons: 'CSV opens in a spreadsheet.', downside: 'It has no types.' }

// Stands in for the terminal: a pane opens when it's allowed to, and a waiting open ends when the pane closes.
function terminal(on: On, isPlaced = true) {
  const seen = { panes: [] as { id: string }[], opened: 0, tools: [] as string[] }
  let close = (_: unknown) => {}
  const closed = () => new Promise(resolve => { close = resolve })
  on('ui.open', (async (_: unknown, e: { id: string; wait?: true }) => {
    if (e.wait) return { value: await closed() }
    seen.opened += 1
    seen.panes = [{ id: e.id }]
    return { value: isPlaced ? { isPlaced } : { isPlaced, reason: 'The terminal is too narrow.' } }
  }) as never)
  on('ui.close', ((_: unknown, e: { value?: unknown }) => {
    seen.panes = []
    close({ isPlaced: true, value: e.value })
    return { value: undefined }
  }) as never)
  on('ui.panes', (() => ({ value: seen.panes })) as never)
  on('session.info', (() => ({ value: { platform: 'linux' } })) as never)
  on('session.id', (() => ({ value: 'own' })) as never)
  on('agent.list', (() => ({ value: [] })) as never)
  on('ui.focus', { plugin: '*' } as never, (() => ({})) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', ((_: unknown, e: { name: string }) => {
    seen.tools.push(e.name)
    return { value: { tool: 'mcp__cadence__' + e.name } }
  }) as never)
  return seen
}

// Stands in for the program: what each request gets back.
const program = (on: On, answer: (request: { typed?: string }) => object) =>
  on('process.run', ((_: unknown, e: { init?: { stdin?: string } }) => ({
    value: { exitCode: 0, stdout: JSON.stringify({ ok: true, ...answer(JSON.parse(e.init?.stdin ?? '')) }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })) as never)

const ask = async ($: Engine, ...questions: object[]) =>
  String((await $.tool.call({ tool: 'mcp__cadence__ask', title: 'Orders', questions } as never)).result)

test('a one-pick question shows its choices, the recommendation, the reasons and the downside, with nothing picked', async ($, on) => {
  terminal(on)
  const asked = ask($, SIZE)
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ key: 'choice-0' }))?.text).toBe('○ Fifty  (recommended)')
  expect((await ui.find({ key: 'choice-1' }))?.text).toBe('○ A hundred')
  expect(await ui.find({ type: 'Markdown', text: /Fifty loads fast\.[^]*More pages to click\./ })).toBeDefined()
  expect(await ui.findAll({ type: 'Text', text: /●/ })).toHaveLength(0)
  await ui.press({ key: 'talk' })
  await asked
  await ui.unmount()
})

test('a pick is saved and stays until Next, and Done hands over every answer', async ($, on) => {
  terminal(on)
  const asked = ask($, SIZE, FORMAT)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'choice-1' })
  expect((await ui.find({ type: 'Text', text: /^● A hundred/ }))?.props.color).toBe('success')
  expect(await ui.find({ type: 'Text', text: '✓ Answered' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: SIZE.ask })).toBeDefined()
  await ui.press({ key: 'next' })
  await ui.press({ key: 'own' })
  await ui.input({ key: 'text-1', text: 'Excel, please' })
  expect((await ui.find({ key: 'next' }))?.text).toBe('Done')
  await ui.press({ key: 'next' })
  const result = await asked
  expect(result).toContain(SIZE.ask + '\n  Answer: A hundred')
  expect(result).toContain(FORMAT.ask + '\n  Answer: Excel, please')
  await ui.unmount()
})

test('several picks are ticked one by one, None clears the rest, and Done hands over the picks', async ($, on) => {
  terminal(on)
  const asked = ask($, { name: 'Risks', ask: 'Which risky areas does it touch?', choices: ['Secrets', 'Payments', 'None of these'], several: true, none: 'None of these' })
  const ui = await $.ui.mount(PANE)
  const ticked = async () => (await ui.findAll({ type: 'Text', text: /^■/ })).map(mark => mark.text)
  expect(await ticked()).toEqual([])
  await ui.press({ key: 'choice-0' })
  await ui.press({ key: 'choice-1' })
  expect(await ticked()).toEqual(['■ Secrets', '■ Payments'])
  await ui.press({ key: 'choice-2' })
  expect(await ticked()).toEqual(['■ None of these'])
  await ui.press({ key: 'choice-0' })
  await ui.press({ key: 'choice-1' })
  expect(await ticked()).toEqual(['■ Secrets', '■ Payments'])
  expect((await ui.find({ key: 'next' }))?.text).toBe('Done')
  await ui.press({ key: 'next' })
  expect(await asked).toContain('Answer: Secrets; Payments')
  await ui.unmount()
})

test('a required text box is not saved empty, and Done hands over what was typed', async ($, on) => {
  terminal(on)
  const asked = ask($, { name: 'Goal', ask: 'What is this for?', required: true })
  const ui = await $.ui.mount(PANE)
  await ui.input({ key: 'text-0', text: '' })
  expect(await ui.find({ type: 'Text', text: /needs an answer/ })).toBeDefined()
  expect(await ui.find({ key: 'next' })).toBeUndefined()
  await ui.input({ key: 'text-0', text: 'Finding old orders' })
  expect((await ui.find({ key: 'next' }))?.text).toBe('Done')
  await ui.press({ key: 'next' })
  expect(await asked).toContain('What is this for?\n  Answer: Finding old orders')
  await ui.unmount()
})

test('Left moves inside the text box, and is held when the keyboard is on a button below it', async () => {
  // The test kit can't press a key in a pane, so this runs the panel's own hooks.
  const hooks: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
  register(((event: string, matcher: { requestId?: string }, hook: never) => {
    if (matcher.requestId === 'ask' || event === 'tool.call') hooks[event] = hook
  }) as never, {})
  const state = new Map<string, unknown>()
  const $ = {
    state: {
      get: async (at: { key: string }) => ({ value: state.get(at.key), version: 0 }),
      set: async (at: { key: string }, value: unknown) => {
        state.set(at.key, value)
        return { isSet: true, version: 0 }
      },
    },
    ui: { panes: async () => [], focus: async () => ({}), scroll: async () => ({}), open: async () => ({ isPlaced: true }) },
  }
  const next = async () => ({ isPassed: true })
  const left = () => hooks['ui.key']!($, { key: 'left' }, next)
  await hooks['tool.call']!($, { title: 'Orders', questions: [{ name: 'Goal', ask: 'What is this for?' }] })
  await hooks['ui.focus']?.($, { element: 'text-0' }, next)
  expect(await left()).toEqual({ isPassed: true })
  await hooks['ui.focus']?.($, { element: 'talk' }, next)
  expect(await left()).toEqual({})
})

test('a panel that can\'t open is closed, and the question box takes over', async ($, on) => {
  const seen = terminal(on, false)
  const result = await ask($, SIZE)
  expect(seen.opened).toBe(1)
  expect(seen.panes).toEqual([])
  expect(result).toContain('AskUserQuestion')
})

test('a message from the phone moves the questions to the question box until the terminal is used again', async ($, on) => {
  const seen = terminal(on)
  on('prompt.submit', (_, e) => ({ text: e.text, origin: e.origin }))
  const say = (kind: 'bridge' | 'composer') => $.prompt.submit({ text: 'hello', wait: false, origin: { kind } })
  const asked = ask($, SIZE, FORMAT)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'choice-0' })
  await say('bridge')
  const result = await asked
  expect(result).toContain(SIZE.ask + '\n  Answer: Fifty')
  expect(result).toContain(FORMAT.ask + '\n  Not answered.')
  expect(result).toContain('AskUserQuestion')
  await ui.unmount()
  expect(await ask($, FORMAT)).toContain('AskUserQuestion')
  expect(seen.opened).toBe(1)
  await say('composer')
  const again = ask($, FORMAT)
  const back = await $.ui.mount(PANE)
  expect(seen.opened).toBe(2)
  await back.press({ key: 'talk' })
  await again
  await back.unmount()
})

test('a session nobody can answer in is not offered the tool', async ($, on) => {
  const seen = terminal(on)
  await $.session.start({ cwd: '/', surface: null, isInteractive: false })
  expect(seen.tools).toEqual([])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  expect(seen.tools).toEqual(['ask'])
})

test('the panel goes from the first question of /cad-agile to the saved epic without Claude', async ($, on) => {
  const seen = terminal(on)
  const title = `"Exports" and 'imports' \\ \`touch ran\` $(touch ran) $HOME`
  const typed = 'Take "it" all with you, $(even this)'
  const requests: unknown[] = []
  const logged: string[] = []
  const replies = [
    { needs: 'questions', title: 'Set up this project', unsaved: 'no epic was saved', saved: '' },
    { ask: { title: 'Set up this project', questions: [SIZE] }, missing: 'openai can\'t review: no key', saved: '' },
    { ask: { title: 'Add an epic', questions: [{ name: 'Description', ask: 'What should this epic achieve?' }] }, missing: '', saved: 'Saved Size: Fifty' },
    { ask: null, missing: '', saved: 'Saved epic 1' },
  ]
  program(on, request => {
    requests.push(request)
    return replies[requests.length - 1]!
  })
  on('ui.log', ((_: unknown, e: { text: string }) => {
    logged.push(e.text)
    return { value: undefined }
  }) as never)
  await $.command.run({ command: 'cadence:cad-agile', args: title, origin: { kind: 'composer' } } as never)
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /openai can't review/ })).toBeDefined()
  await ui.press({ key: 'choice-0' })
  await ui.press({ key: 'next' })
  expect(await ui.find({ type: 'Text', text: 'What should this epic achieve?' })).toBeDefined()
  await ui.input({ key: 'text-0', text: typed })
  await ui.press({ key: 'next' })
  expect(requests).toEqual([
    { typed: title, session: 'own', agentsWorking: false },
    { typed: title },
    { typed: title, answers: { Size: 'Fifty' } },
    { typed: title, answers: { Size: 'Fifty', Description: typed } },
  ])
  expect(logged).toEqual(['Saved Size: Fifty', 'Saved epic 1'])
  expect(seen.panes).toEqual([])
  await ui.unmount()
})

test('the window moves and drops items with the keys, saves each change without Claude, and says why a save failed', async ($, on) => {
  terminal(on)
  const item = (id: number, title: string) =>
    ({ id, title, type: 'bug', epic: { id: 3, title: 'Exports' }, description: 'About ' + title, is_started: id === 1, acceptance_criteria: [] })
  let items = [item(1, 'One'), item(2, 'Two'), item(3, 'Three')]
  const requests: object[] = []
  program(on, request => {
    if (!request.typed) return { done: true, text: 'the list', items }
    requests.push(request)
    if (request.typed === '3 to top') return { ok: false, detail: 'the disk is full' }
    items = request.typed === '1 before 3' ? [items[1]!, items[0]!, items[2]!] : items.filter(one => one.id !== 1)
    return { done: true, saved: 'Done as asked', items }
  })
  await $.command.run({ command: 'cadence:cad-backlog', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 150 } } as never)
  const ui = await $.ui.mount({ ...PANE, requestId: 'backlog', props: { ...PANE.props, title: 'Backlog', placement: 'full', bodyColumns: 150, scroll: { offset: 0, bodyRows: 20 } } })
  const drawn = async (text: RegExp) => (await ui.findAll({ type: 'Text', text, in: 'backlog' })).map(one => one.text)
  const order = async () => (await drawn(/^\d  bug /)).map(line => line[0])
  const press = async (...keys: string[]) => {
    for (const key of keys) await ui.key({ key })
  }
  await ui.resize({ columns: 150, rows: 20 })
  expect((await drawn(/^1  bug /))[0]).toMatch(/^1  bug +One +3 Exports/)
  expect(await drawn(/^About/)).toEqual(['About One'])

  await press('m', 'down')
  expect(requests).toEqual([])
  await press('return')
  expect(await order()).toEqual(['2', '1', '3'])
  await press('d')
  expect(await drawn(/^Drop 1, One\? It's planned or partly built, and its tasks go too\./)).toHaveLength(1)
  await press('y')
  expect(await order()).toEqual(['2', '3'])

  await ui.resize({ columns: 100, rows: 20 })
  expect(await drawn(/^About/)).toEqual(['About Three'])
  await press('t')
  expect(await order()).toEqual(['2', '3'])
  expect(await drawn(/the disk is full/)).toHaveLength(1)
  const own = { session: 'own', agentsWorking: false }
  expect(requests).toEqual([{ typed: '1 before 3', ...own }, { typed: 'drop 1', answers: { Drop: 'Yes' }, ...own }, { typed: '3 to top', ...own }])
  await ui.unmount()
})

test('/cad-next opens the window with the marks and the epics, and c starts the selected one or says why it cannot', async ($, on) => {
  const seen = terminal(on)
  const item = { id: 3, title: 'One', type: 'story', epic: { id: 1, title: 'Exports' }, description: 'About One', is_ready: true, is_started: true }
  const spike = { ...item, id: 2, title: 'Try it', type: 'spike' }
  const list = { items: [spike, item], epics: [{ id: 3, title: 'Logins', description: 'Signing in' }] }
  const happened: string[] = []
  program(on, request => {
    if (!request.typed) return { done: true, text: 'the list', ...list }
    happened.push('line ' + request.typed)
    if (request.typed === '3') return { ok: false, detail: 'Another Claude Code session is busy in this project', hint: 'wait for it' }
    return { needs: 'claude', saved: 'Switched to v7' }
  })
  on('ui.log', ((_: unknown, e: { text: string }) => {
    happened.push(e.text)
    return { value: undefined }
  }) as never)
  on('command.run', ((_: unknown, e: { command: string; args: string }) => {
    happened.push((seen.panes.length ? 'window open, ' : '') + e.command + ' ' + e.args)
    return {}
  }) as never)
  await $.command.run({ command: 'cadence:cad-next', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 150 } } as never)
  const ui = await $.ui.mount({ ...PANE, requestId: 'backlog', props: { ...PANE.props, title: 'Backlog', placement: 'full', bodyColumns: 150, scroll: { offset: 0, bodyRows: 20 } } })
  const drawn = async (text: RegExp) => (await ui.findAll({ type: 'Text', text, in: 'backlog' })).map(one => one.text)
  await ui.resize({ columns: 150, rows: 20 })
  expect((await drawn(/^▶ 3  story +One/))).toHaveLength(1)
  expect((await drawn(/^  3  epic +Logins/))).toHaveLength(1)
  // a started spike above it is passed over
  expect(await drawn(/^spike 2, .*, started$/)).toHaveLength(1)
  await ui.key({ key: 'down' })
  expect(await drawn(/, started, recommended because it's the highest one that's started/)).toHaveLength(1)

  await ui.key({ key: 'c' })
  expect(await drawn(/^✗ Another Claude Code session is busy in this project$/)).toHaveLength(1)
  expect(seen.panes).toHaveLength(1)

  await ui.key({ key: 'down' })
  expect(await drawn(/^epic 3, no stories yet/)).toHaveLength(1)
  await ui.key({ key: 'c' })
  expect(happened).toEqual([
    'line 3', 'Another Claude Code session is busy in this project', 'wait for it',
    'line epic 3', 'Switched to v7', 'cadence:cad-next epic 3',
  ])
  await ui.unmount()
})

test('closing a panel asks first when something would be lost, from Escape in the panel or the chat and from the ✕', async () => {
  // The test kit can't press a key in a pane, so this runs the panel's own hooks.
  type Hook = (...args: unknown[]) => Promise<unknown>
  const hooks: Record<string, Hook> = {}
  register(((event: string, matcher: { requestId?: string; id?: string; key?: string; tool?: string; component?: string }, hook: Hook) => {
    if (matcher.tool || matcher.id === 'ask' || matcher.requestId === 'ask') hooks[event] = hook
    if (matcher.key === 'escape') hooks['chat'] = hook
    if (matcher.component === 'Prompt' && !matcher.key) hooks['typed'] = hook
  }) as never, {})
  const state = new Map<string, unknown>()
  const focused: string[] = []
  let isOpen = false
  let close = (_: unknown) => {}
  const $ = {
    state: {
      get: async (at: { key: string }) => ({ value: state.get(at.key), version: 0 }),
      set: async (at: { key: string }, value: unknown) => {
        state.set(at.key, value)
        return { isSet: true, version: 0 }
      },
    },
    ui: {
      panes: async () => (isOpen ? [{ id: 'ask' }] : []),
      focus: async ({ key }: { key: string }) => {
        focused.push(key)
        return {}
      },
      scroll: async () => ({}),
      open: (pane: { wait?: true; focus?: true }) => {
        if (pane.wait) return new Promise(resolve => { close = resolve })
        isOpen = true
        return Promise.resolve({ isPlaced: true })
      },
      close: async ({ value }: { value?: unknown }) => {
        isOpen = false
        close({ isPlaced: true, value })
      },
    },
  }
  const next = async () => ({ isPassed: true })
  const press = (key: string) => hooks['ui.key']!($, { key }, next)
  const escapeInChat = () => hooks['chat']!($, { key: 'escape' }, next)
  const typeInChat = (key: string) => hooks['typed']!($, { key }, next)
  const mark = () => hooks['ui.close']!($, { id: 'ask', origin: { kind: 'person' } }, next)
  const call = (more: object) =>
    hooks['tool.call']!($, { title: 'Orders', questions: [{ name: 'Draft 1', ask: 'Save this?' }], ...more }) as Promise<{ result: string }>

  // the seal is what says the program made these questions
  const asked = call({ unsaved: 'nothing was saved', drafted: true, seal: '83fd0e15' })
  await new Promise(resolve => setTimeout(resolve, 0))
  for (const way of [() => press('escape'), escapeInChat, mark]) {
    await hooks['ui.focus']!($, { element: 'next' }, next)
    focused.length = 0
    expect(await way()).not.toEqual({ isPassed: true })
    expect([state.get('leaving'), isOpen]).toEqual(['the drafted text', true])
    // opening it again puts the keyboard on the first choice, so it's put back where it was
    expect(focused).toEqual(['next'])
    expect(await press('n')).toEqual({})
    expect([state.get('leaving'), isOpen]).toEqual(['', true])
  }
  // with text in the chat box the keyboard stays there, and the next key answers without ending up in it
  for (const [key, staysOpen] of [['n', true], ['y', false]] as const) {
    await mark()
    expect(await typeInChat(key)).toEqual({})
    await new Promise(resolve => setTimeout(resolve, 0))
    expect([state.get('leaving'), isOpen]).toEqual(['', staysOpen])
    if (staysOpen) expect(await typeInChat(key)).toEqual({ isPassed: true })
  }
  expect((await asked).result).toContain('The panel was closed. Nothing from it was saved. What was saved earlier stays saved. Stop here')

  // with nothing to lose, the chat's Escape and the ✕ go through, and Escape in the panel just closes it
  // Claude fills the program's fields in for its own questions too, and without the seal they count for nothing
  const plain = call({ unsaved: 'the stories are not saved', drafted: true })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(await escapeInChat()).toEqual({ isPassed: true })
  expect(await mark()).toEqual({ isPassed: true })
  await press('escape')
  expect(isOpen).toBe(false)
  expect((await plain).result).toContain('closed the panel early')
})

test('all of the buttons and the answered mark take a second line in a terminal of 110 by 32', async ($, on) => {
  terminal(on)
  const asked = ask($, SIZE, FORMAT)
  // the panel such a terminal gives
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 44, scroll: { offset: 0, bodyRows: 30 } } })
  await ui.press({ key: 'choice-0' })
  await ui.press({ key: 'next' })
  await ui.press({ key: 'choice-0' })
  const rows = (await ui.findAll({ type: 'Box' })).filter(box => box.props.flexWrap === 'wrap')
  expect(rows).toHaveLength(1)
  for (const shown of ['Back', 'Done', 'Talk to Claude about it', '✓ Answered']) expect(rows[0]?.text).toContain(shown)
  await ui.press({ key: 'talk' })
  await asked
  await ui.unmount()
})
