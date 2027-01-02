import { expect, mock, test } from 'claude-code/testing'
import type { EngineInterface, On, RenderInput } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import { NEXT_CALL } from '../hooks/clear'
import { register } from '../hooks/panel'
import { press as pressSettings } from '../hooks/settings'

const PANE = {
  plugin: 'cadence', component: 'Pane', requestId: 'ask', surface: 'terminal',
  props: { title: 'Orders', isFocused: true, bodyColumns: 70, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
} as const

const SIZE = { name: 'Size', ask: 'How many orders per page?', choices: ['Fifty', 'A hundred'], reasons: 'Fifty loads fast.', downside: 'More pages to click.' }
const FORMAT = { name: 'Format', ask: 'Which file format?', choices: ['CSV', 'JSON'], reasons: 'CSV opens in a spreadsheet.', downside: 'It has no types.' }

// Stands in for the terminal: a pane opens when it's allowed to, and a waiting open ends when the pane closes.
function terminal(on: On, isPlaced = true) {
  const seen = { panes: [] as { id: string; isPlaced: boolean }[], opened: 0, tools: [] as string[], agents: [] as { id?: string; type: string; status: string; startTime?: number; contextWindowSize?: number }[], session: 'own', surfaces: ['terminal'], under: [] as (string | undefined)[], copy: undefined as string | undefined, isPlaced, stop: () => {} }
  let close = (_: unknown) => {}
  const closed = () => new Promise(resolve => { close = resolve })
  const without = (id: string) => seen.panes.filter(pane => pane.id !== id)
  // what Claude Code does when you stop Claude
  seen.stop = () => {
    seen.panes = without('ask')
    close({ isPlaced: true, origin: { kind: 'unload' } })
  }
  on('ui.open', (async (_: unknown, e: { id: string; wait?: true }) => {
    if (e.wait) return { value: await closed() }
    seen.opened += 1
    seen.panes = [...without(e.id), { id: e.id, isPlaced: seen.isPlaced }]
    return { value: seen.isPlaced ? { isPlaced: true } : { isPlaced: false, reason: 'The terminal is too narrow.' } }
  }) as never)
  on('ui.close', ((_: unknown, e: { id: string; value?: unknown }) => {
    seen.panes = without(e.id)
    // only the panel that asks is ever waited on
    if (e.id === 'ask') close({ isPlaced: true, value: e.value })
    return { value: undefined }
  }) as never)
  on('ui.panes', (() => ({ value: seen.panes })) as never)
  on('session.info', (() => ({ value: { platform: 'linux' } })) as never)
  on('session.id', (() => ({ value: seen.session })) as never)
  on('session.surfaces', (() => ({ value: seen.surfaces })) as never)
  // the line under the prompt
  on('ui.status', ((_: unknown, e: { text?: string }) => {
    seen.under.push(e.text)
    return { value: undefined }
  }) as never)
  on('agent.list', (() => ({ value: seen.agents })) as never)
  on('ui.focus', { plugin: '*' } as never, (() => ({})) as never)
  on('env.set', { name: 'CADENCE_AFTER_CLEAR' }, (() => ({ value: {} })) as never)
  on('env.set', { name: 'CADENCE_COPY' }, ((_: unknown, e: { value?: string }) => {
    seen.copy = e.value
    return { value: {} }
  }) as never)
  on('env.get', { name: 'CADENCE_COPY' }, (() => ({ value: seen.copy })) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', ((_: unknown, e: { name: string }) => {
    seen.tools.push(e.name)
    return { value: { tool: 'mcp__cadence__' + e.name } }
  }) as never)
  return seen
}

// Stands in for the program: what each request gets back.
const program = (on: On, answer: (request: { typed?: string; role?: string }, argv: string[]) => object) =>
  on('process.run', ((_: unknown, e: { argv: string[]; init?: { stdin?: string } }) => ({
    value: { exitCode: 0, stdout: JSON.stringify({ ok: true, ...answer(JSON.parse(e.init?.stdin ?? ''), e.argv) }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })) as never)

type Hook = (...args: unknown[]) => Promise<unknown>
type Matcher = { requestId?: string; id?: string; key?: string; tool?: unknown; command?: unknown; component?: string }

// The panel's own hooks, for what the test kit can't do, such as press a key in a pane. Each is kept under the name
// it's given here, and left out without one.
function ownHooks(nameOf: (event: string, matcher: Matcher) => string | false | undefined) {
  const hooks: Record<string, Hook> = {}
  register(((event: string, matcher: Matcher, hook: Hook) => {
    const name = nameOf(event, matcher)
    if (name) hooks[name] = typeof matcher === 'function' ? (matcher as Hook) : hook
    return { catch: () => {} }
  }) as never, {})
  return hooks
}

// Stands in for what the plugin remembers, where `held` is what's in it.
function memory() {
  const held = new Map<string, unknown>()
  const state = {
    get: async (at: { key: string }) => ({ value: held.get(at.key), version: 0 }),
    set: async (at: { key: string }, value: unknown) => {
      held.set(at.key, value)
      return { isSet: true, version: 0 }
    },
  }
  return { held, state }
}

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
  const hooks = ownHooks((event, matcher) => (matcher.requestId === 'ask' || event === 'tool.call') && event)
  const { state } = memory()
  const $ = {
    state,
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
  let openOnArrival: string[] = []
  on('session.receive', (_, e) => {
    openOnArrival = seen.panes.map(pane => pane.id)
    return { text: e.text }
  })
  const asked = ask($, SIZE, FORMAT)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'choice-0' })
  await $.session.receive({ text: 'hello', origin: { kind: 'bridge' } })
  expect(openOnArrival).toEqual(['ask'])
  const result = await asked
  expect(result).toContain(SIZE.ask + '\n  Answer: Fifty')
  expect(result).toContain(FORMAT.ask + '\n  Not answered.')
  expect(result).toContain('AskUserQuestion')
  await ui.unmount()
  expect(await ask($, FORMAT)).toContain('AskUserQuestion')
  expect(seen.opened).toBe(1)
  await $.prompt.submit({ text: 'hello', wait: false, origin: { kind: 'composer' } })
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
  expect(seen.tools).toEqual(['release', 'ask'])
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

const PLANNER = {
  setting: 'roles.cad-planner.model', tab: 'Plan', plain: { name: "Planner's model", about: 'What the agent that writes the plan runs on' }, takes: 'session or opus', instead: null,
  choices: [{ value: 'session', about: 'the model your session runs on' }, { value: 'opus', about: 'for most coding and other complex work' }],
  here: { value: 'session', from: 'Cadence' }, for_all: { value: 'session', from: 'Cadence' },
}
const PROTECTED = {
  ...PLANNER, setting: 'git.protected_branches', tab: 'Git', plain: { name: 'Protected branches', about: 'The branches Cadence guards' },
  takes: 'branch names', choices: [], here: { value: 'trunk', from: 'all projects' }, for_all: { value: 'trunk', from: 'all projects' },
}
const BYPASS = {
  ...PLANNER, setting: 'git.guard_bypass', tab: 'Git', plain: { name: 'Skip the check before a push', about: 'Whether pushes go through unchecked' },
  choices: [{ value: 'true', about: 'they go through' }, { value: 'false', about: 'they are checked' }],
  here: { value: 'false', from: 'Cadence' }, for_all: null,
}

const TESTS = {
  ...PLANNER, setting: 'workflow.test_command', tab: 'Build', plain: { name: 'Test command', about: 'Runs the whole test suite' }, takes: 'any command on one line',
  instead: "the project's own test script", choices: [], here: { value: null, from: 'Cadence' }, for_all: { value: null, from: 'Cadence' },
}

// The settings with their panel open, and a program that saves each change into them unless `refuse` says why not.
async function openedSettings($: Engine, on: On, { typed = '', refuse = '', placement = 'full' as 'full' | 'inline' } = {}) {
  const seen = terminal(on)
  let lines: (typeof PLANNER | typeof BYPASS | typeof TESTS)[] = [PLANNER, TESTS, PROTECTED, BYPASS]
  const sent: object[] = []
  const opening = typed ? { tab: 'Git', setting: typed } : { tab: 'Plan', setting: null }
  program(on, ({ session, agentsWorking, ...request }: { typed?: string; answers?: Record<string, string>; session?: string; agentsWorking?: boolean }) => {
    const settings = () => ({ opening, has_project: true, lines })
    const { typed: line = '', answers } = request
    if (!answers && (line === '' || line === typed)) return { needs: 'questions', title: 'Change a setting', settings: settings() }
    sent.push(request)
    if (refuse) return { ok: false, detail: refuse }
    const isForAll = answers ? answers.Where === 'all projects' : line.startsWith('--global ')
    const [setting, value] = answers ? [answers.Setting, answers['New value']] : line.replace('--global ', '').split('=')
    const now = { value: value!, from: isForAll ? 'all projects' : 'this project' }
    lines = lines.map(one => (one.setting !== setting ? one : isForAll ? { ...one, for_all: now } : { ...one, here: now }) as typeof one)
    return { done: true, saved: 'Saved ' + (answers ? setting : line), settings: settings() }
  })
  const said = await $.command.run({ command: 'cadence:cad-config', args: typed, origin: { kind: 'composer' }, presentation: { isFullscreen: placement === 'full', columns: 150 } } as never) as { text: string }
  const ui = await $.ui.mount({ ...PANE, requestId: 'settings', props: { ...PANE.props, title: 'Settings', placement, bodyColumns: 150, scroll: { offset: 0, bodyRows: 30 } } })
  const press = async (...keys: string[]) => {
    for (const key of keys) await ui.key({ key })
  }
  const drawn = async (text: RegExp) => (await ui.findAll({ type: 'Text', text })).map(one => one.text)
  return { seen, sent, said: said.text, ui, press, drawn }
}

test('/cad-config opens its panel on the tab and the setting of the word, and the arrows look through it', async ($, on) => {
  const { seen, said, ui, press, drawn } = await openedSettings($, on, { typed: 'git.guard_bypass' })
  expect(said).toBe('The settings are open in a panel.')
  expect(seen.panes).toEqual([{ id: 'settings', isPlaced: true }])
  expect(await drawn(/^Whether pushes go through unchecked\nfalse: they are checked$/)).toHaveLength(1)
  expect(await drawn(/^● Protected branches +git\.protected_branches +trunk +all projects/)).toHaveLength(1)
  expect(await drawn(/^  Skip the check before a push +git\.guard_bypass +false +Cadence/)).toHaveLength(1)
  await press('up')
  expect(await drawn(/^The branches Cadence guards/)).toHaveLength(1)
  await press('left', 'left')
  expect(await drawn(/^  Planner's model  roles\.cad-planner\.model  session  Cadence/)).toHaveLength(1)
  expect(await drawn(/git\.protected_branches/)).toHaveLength(0)
  await press('right', 'right', 'down')
  expect(await drawn(/^Whether pushes go through unchecked/)).toHaveLength(1)
  await ui.unmount()
})

test('a choice is saved as the line you would type, for this project or for all, and d takes it out', async ($, on) => {
  const { sent, ui, press, drawn } = await openedSettings($, on)
  await press('return')
  expect(await drawn(/^    opus     for most coding/)).toHaveLength(1)
  await press('down', 'return')
  expect(await drawn(/^● Planner's model .* opus +this project/)).toHaveLength(1)
  expect(await drawn(/^    opus     for most coding/)).toHaveLength(0)
  expect(await drawn(/^✓ Saved roles\.cad-planner\.model=opus$/)).toHaveLength(1)
  await press('s')
  expect(await drawn(/^  Planner's model .* session +Cadence, but this project has opus/)).toHaveLength(1)
  await press('return', 'down', 'return', 's', 'd')
  expect(sent).toEqual([
    { typed: 'roles.cad-planner.model=opus' }, { typed: '--global roles.cad-planner.model=opus' }, { typed: 'roles.cad-planner.model=' },
  ])
  await press('right', 'right', 'd')
  expect(await drawn(/^✗ This value is the one for all projects\. Press s first, then d\.$/)).toHaveLength(1)
  await press('s', 'down', 'return', 'd')
  expect(await drawn(/^    true/)).toHaveLength(0)
  expect(await drawn(/It's only for one project, so it can't be changed from here\./)).toHaveLength(1)
  expect(sent).toHaveLength(3)
  await ui.unmount()
})

test('a refused choice says why and leaves the choices open', async ($, on) => {
  const { ui, press, drawn } = await openedSettings($, on, { refuse: 'the disk is full' })
  await press('return', 'down', 'return')
  expect(await drawn(/^✗ the disk is full$/)).toHaveLength(1)
  expect(await drawn(/^    opus     for most coding/)).toHaveLength(1)
  await ui.unmount()
})

test('what you type in the field is saved whole, and nothing in it does what d does', async ($, on) => {
  const { sent, ui, press, drawn } = await openedSettings($, on)
  await press('right', 'return')
  expect((await ui.find({ key: 'value' }))?.props).toMatchObject({ value: '', placeholder: 'any command on one line' })
  await ui.input({ key: 'value', text: 'cargo test --global' })
  expect(await ui.find({ key: 'value' })).toBeUndefined()
  expect(await drawn(/^● Test command  workflow\.test_command  cargo test --global  this project/)).toHaveLength(1)
  await press('return')
  expect((await ui.find({ key: 'value' }))?.props).toMatchObject({ value: 'cargo test --global' })
  await ui.input({ key: 'value', text: '' })
  expect(sent).toEqual([
    { typed: '', answers: { Setting: 'workflow.test_command', 'New value': 'cargo test --global', Where: 'this project' } },
    { typed: 'workflow.test_command=' },
  ])
  await ui.unmount()
})

test('a refused value stays in the field with the reason', async ($, on) => {
  const { ui, press, drawn } = await openedSettings($, on, { refuse: 'the disk is full' })
  await press('right', 'return')
  await ui.input({ key: 'value', text: 'make test' })
  expect(await drawn(/^✗ the disk is full$/)).toHaveLength(1)
  expect((await ui.find({ key: 'value' }))?.props).toMatchObject({ value: 'make test' })
  await ui.unmount()
})

test('up or down leaves the field and saves nothing', async ($, on) => {
  const { sent, ui, press } = await openedSettings($, on)
  await press('right', 'return')
  const move = (kind: string, element: string) => $.ui.focus({ plugin: 'cadence', component: 'Pane', requestId: 'settings', element, origin: { kind, name: 'cadence' } } as never)
  await move('plugin', 'keys')
  expect(await ui.find({ key: 'value' })).toBeDefined()
  await move('person', 'keys')
  expect(await ui.find({ key: 'value' })).toBeUndefined()
  expect(sent).toEqual([])
  await ui.unmount()
})

test('outside the full window the line with the keys is a button that does what Enter does', async ($, on) => {
  const { sent, ui, drawn } = await openedSettings($, on, { placement: 'inline' })
  await ui.press({ key: 'keys' })
  expect(await drawn(/^    opus     for most coding/)).toHaveLength(1)
  await ui.press({ key: 'keys' })
  expect(await drawn(/^    opus     for most coding/)).toHaveLength(0)
  expect(sent).toEqual([{ typed: 'roles.cad-planner.model=session' }])
  // a typed change shows in the open panel, which stays where it is
  await $.command.run({ command: 'cadence:cad-config', args: 'roles.cad-planner.model=opus', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 150 } } as never)
  expect(await drawn(/^● Planner's model .* opus +this project/)).toHaveLength(1)
  await ui.unmount()
})

test('outside the full window the keys are the panel\'s, and Escape and what you type in the field are not', async () => {
  const hooks = ownHooks((event, matcher) => (matcher.requestId === 'settings' || matcher.command === 'cadence:cad-config') && event)
  const { held, state } = memory()
  const reply = { ok: true, needs: 'questions', settings: { opening: { tab: 'Plan', setting: null }, has_project: true, lines: [PLANNER, TESTS] } }
  const $ = {
    state,
    plugin: { root: '/cadence' },
    env: { get: async () => undefined, set: async () => ({}) },
    session: { info: async () => ({ platform: 'linux' }), id: async () => 'own' },
    agent: { list: async () => [] },
    process: { run: async () => ({ stdout: JSON.stringify(reply), stderr: '' }) },
    ui: { panes: async () => [], focus: async () => ({}), open: async () => ({ isPlaced: true }) },
  }
  const next = async () => ({ isPassed: true })
  await hooks['command.run']!($, { args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } }, next)
  const press = (key: string) => hooks['ui.key']!($, { key }, next)
  expect(await press('escape')).toEqual({ isPassed: true })
  expect(await press('return')).toEqual({ isPassed: true })
  expect(await press('x')).toEqual({})
  expect(await press('right')).toEqual({})
  // the button under the keyboard does this one
  await pressSettings($ as never, { key: 'return' })
  expect(held.get('settings')).toMatchObject({ tab: 'Build', setting: 'workflow.test_command', open: { text: '' } })

  expect(await press('s')).toEqual({ isPassed: true })
  expect(await press('left')).toEqual({ isPassed: true })
  expect(await press('down')).toEqual({})
  // s only flips the switch once the field is closed
  await pressSettings($ as never, { key: 's' })
  expect(held.get('settings')).toMatchObject({ tab: 'Build', isForAll: true, open: null })
})

test('without a place for the panel, and from the phone, the settings go to Claude for the question box', async ($, on) => {
  const seen = terminal(on, false)
  on('tool.list', (() => ({ value: [{ name: 'AskUserQuestion' }] })) as never)
  program(on, () => ({ needs: 'questions', title: 'Change a setting', settings: { opening: { tab: 'Plan', setting: null }, has_project: true, lines: [PLANNER] } }))
  let toClaude = 0
  on('command.run', (() => {
    toClaude += 1
    return {}
  }) as never)
  const type = (kind: string) => $.command.run({ command: 'cadence:cad-config', args: '', origin: { kind }, presentation: { isFullscreen: true, columns: 150 } } as never)
  await type('composer')
  // only the settings' own panel was tried
  expect([toClaude, seen.opened, seen.panes]).toEqual([1, 1, []])
  await type('bridge')
  expect([toClaude, seen.opened]).toEqual([2, 1])
})

test('closing a panel asks first when something would be lost, from Escape in the panel or the chat and from the ✕', async () => {
  const hooks = ownHooks((event, matcher) => {
    if (matcher.tool || matcher.id === 'ask' || matcher.requestId === 'ask') return event
    if (matcher.key === 'escape') return 'chat'
    return matcher.component === 'Prompt' && !matcher.key && 'typed'
  })
  const { held, state } = memory()
  const focused: string[] = []
  let isOpen = false
  let close = (_: unknown) => {}
  const $ = {
    state,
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
    expect([held.get('leaving'), isOpen]).toEqual(['the drafted text', true])
    // opening it again puts the keyboard on the first choice, so it's put back where it was
    expect(focused).toEqual(['next'])
    expect(await press('n')).toEqual({})
    expect([held.get('leaving'), isOpen]).toEqual(['', true])
  }
  // with text in the chat box the keyboard stays there, and the next key answers without ending up in it
  for (const [key, staysOpen] of [['n', true], ['y', false]] as const) {
    await mark()
    expect(await typeInChat(key)).toEqual({})
    await new Promise(resolve => setTimeout(resolve, 0))
    expect([held.get('leaving'), isOpen]).toEqual(['', staysOpen])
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

// Stands in for the rows Claude Code draws itself, and hears the id it gave the last call the panel remembered.
function ownRows(on: On) {
  const seen = { lastCall: '' }
  on('state.set', { plugin: 'cadence', key: 'exchanges' }, (_, e, next) => {
    seen.lastCall = Object.keys(e.value).at(-1) ?? ''
    return next(e)
  })
  on('ui.render', { plugin: '*' } as never, (($: EngineInterface, e: RenderInput) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{'Claude Code draws ' + e.component}</Text>
  }) as never)
  return seen
}

// What the chat shows for a call: each line of the call, and what's under them.
const inChat = async ($: Engine, call: string, { isRunning = false, isErrored = false, isExpanded = false } = {}) => {
  const row = { plugin: 'cadence', surface: 'terminal', requestId: call } as const
  const props = { tool_use_id: call, tool: 'mcp__cadence__ask', isErrored, isExpanded }
  const use = await $.ui.mount({ ...row, component: 'ToolUse', props: { ...props, input: {}, isRunning, isInterrupted: false } })
  const result = await $.ui.mount({ ...row, component: 'ToolResult', props: { ...props, output: '' } })
  const texts = async (drawn: typeof use | typeof result) => (await drawn.findAll({ type: 'Text' })).map(text => text.text)
  const lines = (await use.findAll({ type: 'Box' })).filter(box => box.props.flexDirection === 'row' && box.text.startsWith('Asked'))
  const shown = { lines: lines.map(line => line.text), use: await texts(use), result: await texts(result) }
  await use.unmount()
  await result.unmount()
  return shown
}

test('a question is one line in the chat, with the answer once it is given', async ($, on) => {
  terminal(on)
  const rows = ownRows(on)
  const asked = ask($, SIZE)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'choice-0' })
  const call = rows.lastCall
  expect((await inChat($, call, { isRunning: true })).lines).toEqual(['Asked in the panel: How many orders per page?'])
  await ui.press({ key: 'next' })
  await asked
  const shown = await inChat($, call)
  expect(shown.lines).toEqual(['Asked in the panel: How many orders per page? Fifty'])
  expect(shown.result).toEqual([])
  await ui.unmount()
})

test('several questions are a line each, also when the panel closed before the last one', async ($, on) => {
  terminal(on)
  const rows = ownRows(on)
  const risks = { name: 'Risks', ask: 'Which risky areas\ndoes it touch?', choices: ['Secrets', 'Payments', 'Logins'], several: true }
  const asked = ask($, risks, { name: 'Note', ask: 'Anything else?' }, FORMAT)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'choice-0' })
  await ui.press({ key: 'choice-1' })
  await ui.press({ key: 'next' })
  await ui.input({ key: 'text-1', text: '' })
  await ui.press({ key: 'next' })
  await ui.press({ key: 'talk' })
  await asked
  expect((await inChat($, rows.lastCall)).lines).toEqual([
    'Asked in the panel: Which risky areas does it touch? Secrets; Payments',
    'Asked in the panel: Anything else? Left empty',
    'Asked in the panel: Which file format? Not answered',
  ])
  await ui.unmount()
})

test('stopping Claude leaves every question not answered', async ($, on) => {
  const seen = terminal(on)
  const rows = ownRows(on)
  const asked = ask($, SIZE, FORMAT)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'choice-0' })
  seen.stop()
  await asked
  expect((await inChat($, rows.lastCall)).lines).toEqual([
    'Asked in the panel: How many orders per page? Not answered',
    'Asked in the panel: Which file format? Not answered',
  ])
  await ui.unmount()
})

test('ctrl+o shows what Claude Code draws, and so does the result of a call that ended in an error', async ($, on) => {
  terminal(on)
  const rows = ownRows(on)
  const asked = ask($, SIZE)
  await yes($)
  await asked
  const call = rows.lastCall
  expect(await inChat($, call, { isExpanded: true })).toEqual({ lines: [], use: ['Claude Code draws ToolUse'], result: ['Claude Code draws ToolResult'] })
  expect((await inChat($, call, { isErrored: true })).result).toEqual(['Claude Code draws ToolResult'])
})

test('the oldest call gives up its line when there is too much to remember, and no answer gets lost', async ($, on) => {
  terminal(on)
  const rows = ownRows(on)
  const calls: string[] = []
  for (const letter of ['a', 'b', 'c']) {
    const asked = ask($, { ...SIZE, ask: letter.repeat(45_000) })
    await yes($)
    expect(await asked).toContain('Answer: Fifty')
    calls.push(rows.lastCall)
  }
  expect((await inChat($, calls[2]!)).lines).toEqual(['Asked in the panel: ' + 'c'.repeat(45_000) + ' Fifty'])
  expect((await inChat($, calls[0]!)).use).toEqual(['Claude Code draws ToolUse'])
})

const RELEASE_PANE = { ...PANE, requestId: 'release', props: { ...PANE.props, title: 'Release v7.0.0', isFocused: false } } as const

test('the release panel counts every second and looks every five, also once closed, and every ending reaches the chat', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-28T10:00:00Z') })
  const seen = terminal(on)
  const logged: string[] = []
  const heard: (readonly string[] | undefined)[] = []
  on('ui.log', ((_: unknown, e: { text: string }) => {
    logged.push(e.text)
    return { value: undefined }
  }) as never)
  on('prompt.submit', (_, e) => {
    heard.push(e.context)
    return { text: e.text, origin: e.origin }
  })

  const follow = { version: 'v7.0.0', main: { needs_request: true, checks: ['self-verify'] } }
  const job = { mark: '●', text: 'self-verify', note: 'Run it', started_at: '2026-12-28T10:00:00Z', is_under: true }
  const lines = [{ mark: '✓', text: 'Merged into main and tagged here' }, { mark: '●', text: 'Checks: 0 of 1 passed' }, job]
  const onItsWay = 'v7.0.0 is on its way, and you can follow it in the panel. Closing the panel doesn\'t stop the release.'
  const released = 'v7.0.0 has been released, and everything is up to date on the remote.'
  const done = [{ mark: '✓', text: 'Merged into main and tagged here' }, { mark: '✓', text: 'Checks: all 1 passed' }]
  const local = 'v8.0.0 has been released. This project doesn\'t have a remote, so it is only local.\n\nExports\n- Write CSV'
  const requests: object[] = []
  // what was open each time the program was called
  const open: string[] = []
  const replies: object[] = [
    { saved: '', text: onItsWay, lines, follow },
    // a look that saw nothing
    { saved: '', follow },
    { saved: '', follow },
    { saved: '', done: true, text: released, lines: done },
    { needs: 'questions', title: 'Release', unsaved: 'nothing was released', saved: '' },
    { ask: { title: 'Release', questions: [{ name: 'Version', ask: 'What version is this release?', required: true }] }, missing: '', saved: '' },
    { ask: null, missing: '', saved: '', done: true, text: local },
  ]
  program(on, request => {
    requests.push(request)
    open.push(seen.panes.map(pane => pane.id).join(' '))
    return replies[requests.length - 1]!
  })
  const type = (args: string) => $.command.run({ command: 'cadence:cad-release', args, origin: { kind: 'composer' } } as never) as Promise<{ text: string }>

  expect((await type('v7.0.0')).text).toBe(onItsWay)
  expect(seen.panes).toEqual([{ id: 'release', isPlaced: true }])
  const ui = await $.ui.mount(RELEASE_PANE)
  const drawn = async (text: RegExp) => (await ui.findAll({ type: 'Text', text })).map(one => one.text)
  expect(await drawn(/^Release v7\.0\.0$/)).toHaveLength(1)
  expect(await drawn(/self-verify  Run it  0:00$/)).toHaveLength(1)
  await clock.advance(1000)
  expect(await drawn(/self-verify  Run it  0:01$/)).toHaveLength(1)
  expect(requests).toHaveLength(1)
  await clock.advance(4000)
  const own = { session: 'own', agentsWorking: false }
  expect(requests[1]).toEqual({ typed: 'v7.0.0', follow, ...own })
  // the old lines stay
  expect(await drawn(/self-verify  Run it  0:05$/)).toHaveLength(1)
  await ui.unmount()

  // closed by hand, which takes it off the list. It goes on looking, and nothing turns up under the prompt.
  seen.panes = []
  await clock.advance(5000)
  expect(requests).toHaveLength(3)
  expect(seen.under.filter(Boolean)).toEqual([])

  // typed again where it can't be drawn: nothing new starts, and there's one line under the prompt
  seen.isPlaced = false
  expect((await type('v7.0.0')).text).toBe(onItsWay)
  expect(requests).toHaveLength(3)
  expect(seen.under.at(-1)).toBe('v7.0.0 · checks: 0 of 1 passed · 0:10')
  await clock.advance(5000)
  expect(logged).toEqual([released])
  expect(seen.under.at(-1)).toBeUndefined()
  expect(seen.panes).toEqual([])
  await clock.advance(10_000)
  expect(requests).toHaveLength(4)
  const say = () => $.prompt.submit({ text: 'and now?', wait: false, origin: { kind: 'composer' } })
  await say()
  await say()
  expect(heard).toEqual([['This is how /cad-release ended. The user has seen it:\n' + released], undefined])

  // asked for the version, the release panel opens behind the question and closes when there's nothing to follow
  seen.isPlaced = true
  logged.length = 0
  await type('')
  const question = await $.ui.mount(PANE)
  await question.input({ key: 'text-0', text: 'v8.0.0' })
  await question.press({ key: 'next' })
  expect(requests.at(-1)).toEqual({ typed: '', answers: { Version: 'v8.0.0' }, ...own })
  expect(open.at(-1)).toBe('ask release')
  expect(logged.join('\n')).toBe(local)
  expect(seen.panes).toEqual([])
  await question.unmount()
})

test('after a failed check Claude gets what the program gave, and its tool brings the release back', async ($, on) => {
  const clock = mock.clock(on)
  const seen = terminal(on)
  const submitted: { text: string; context?: readonly string[] }[] = []
  on('prompt.submit', (_, e) => {
    submitted.push({ text: e.text, context: e.context })
    return { text: e.text, origin: e.origin }
  })
  on('ui.log', (() => ({ value: undefined })) as never)
  on('fs.read', (() => ({ value: 'Before.\n<step name="failed-check">\nAsk before you fix it.\n</step>\nAfter.' })) as never)
  const follow = { version: 'v7.0.0' }
  const failed = 'v7.0.0 has not been released because self-verify failed. You can look at the run here:\nhttps://github.com/team/app/actions/runs/5/job/9'
  const check = { log: 'gh api repos/team/app/actions/jobs/9/logs', branch: 'v7' }
  const lines = [{ mark: '✗', text: 'Checks: self-verify failed' }]
  const requests: object[] = []
  const replies: object[] = [
    { saved: '', text: 'on its way', lines: [{ mark: '●', text: 'Checks: 0 of 1 passed' }], follow },
    { saved: '', done: true, text: failed, failed: check, lines },
    { saved: '', text: 'on its way again', lines: [{ mark: '●', text: 'Checks: 0 of 1 passed' }], follow },
  ]
  program(on, request => {
    requests.push(request)
    return replies[requests.length - 1]!
  })
  const again = () => $.tool.call({ tool: 'mcp__cadence__release' } as never)

  expect(JSON.stringify(await again())).toContain('no failed check')
  expect(requests).toEqual([])
  await $.command.run({ command: 'cadence:cad-release', args: 'v7.0.0', origin: { kind: 'composer' } } as never)
  await clock.advance(5000)
  expect(submitted.map(one => one.text)).toEqual([
    failed + '\n\nfailed: ' + JSON.stringify(check) + '\n\n<step name="failed-check">\nAsk before you fix it.\n</step>',
  ])
  // it stays for you to see what failed
  expect(seen.panes.map(pane => pane.id)).toEqual(['release'])
  // Claude has heard, so your next message carries nothing
  await $.prompt.submit({ text: 'yes', wait: false, origin: { kind: 'composer' } })
  expect(submitted.at(-1)).toEqual({ text: 'yes', context: undefined })

  expect(String((await again()).result)).toBe('on its way again')
  expect(requests.at(-1)).toEqual({ typed: 'v7.0.0', session: 'own', agentsWorking: false })
  const ui = await $.ui.mount(RELEASE_PANE)
  expect(await ui.find({ type: 'Text', text: /● Checks: 0 of 1 passed/ })).toBeDefined()
  await ui.unmount()
  // it's on its way, so there's nothing to run again
  expect(JSON.stringify(await again())).toContain('no failed check')
  expect(requests).toHaveLength(3)
})

const OUT = { version: 'v6.0.3', is_out: true }
const RELEASED = 'v6.0.3 has been released, and everything is up to date on the remote.'
const IN_V7 = 'patch-6.0.3 is in v7 now.'
const BRING = { name: 'Bring in', ask: 'Do you want to bring patch-6.0.3 into v7 now?', choices: ['Yes', 'Not now'], reasons: 'v7 doesn\'t have these fixes yet.', downside: 'The two can clash, and then you have that to settle first.' }
// What a panel call or a look gets once the release is out with that question left.
const LEFT = { ask: { title: 'Release', questions: [BRING] }, missing: '', unsaved: 'patch-6.0.3 isn\'t in v7 yet', follow: OUT }
// What a typed line gets then.
const LEFT_ON_LINE = { saved: RELEASED, needs: 'questions', title: 'Release', unsaved: LEFT.unsaved, follow: OUT }
const OWN = { session: 'own', agentsWorking: false }

// What the chat shows, and what goes to Claude.
function chat(on: On) {
  const seen = { clock: mock.clock(on), logged: [] as string[], submitted: [] as { text: string; context?: readonly string[] }[] }
  on('ui.log', ((_: unknown, e: { text: string }) => {
    seen.logged.push(e.text)
    return { value: undefined }
  }) as never)
  on('prompt.submit', (_, e) => {
    seen.submitted.push({ text: e.text, context: e.context })
    return { text: e.text, origin: e.origin }
  })
  return seen
}

// Each request gets the next of these, and is kept.
const answersInTurn = (on: On, replies: object[]) => {
  const requests: object[] = []
  program(on, request => {
    requests.push(request)
    return replies[requests.length - 1]!
  })
  return requests
}

const release = ($: Engine, args: string) => $.command.run({ command: 'cadence:cad-release', args, origin: { kind: 'composer' } } as never) as Promise<{ text: string }>
const say = ($: Engine) => $.prompt.submit({ text: 'and now?', wait: false, origin: { kind: 'composer' } })
const news = (...lines: string[]) => ['This is how /cad-release ended. The user has seen it:\n' + lines.join('\n')]

const yes = async ($: Engine) => {
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'choice-0' })
  await ui.press({ key: 'next' })
  await ui.unmount()
}

test('a look that finds the release out with a question asks it, and Claude gets both texts', async ($, on) => {
  const seen = terminal(on)
  const heard = chat(on)
  const { clock } = heard
  const follow = { version: 'v6.0.3' }
  const requests = answersInTurn(on, [
    { saved: '', text: 'on its way', lines: [{ mark: '●', text: 'Checks: 0 of 1 passed' }], follow },
    { ...LEFT, saved: RELEASED, lines: [{ mark: '✓', text: 'Checks: all 1 passed' }] },
    { ...LEFT, saved: '' },
    { ask: null, missing: '', saved: '', done: true, text: IN_V7 },
  ])

  await release($, 'v6.0.3')
  await clock.advance(5000)
  expect(heard.logged).toEqual([RELEASED])
  expect(seen.panes.map(pane => pane.id)).toEqual(['ask'])
  await yes($)

  expect(requests.slice(2)).toEqual([
    { typed: 'v6.0.3', follow: OUT, ...OWN },
    { typed: 'v6.0.3', answers: { 'Bring in': 'Yes' }, follow: OUT, ...OWN },
  ])
  expect(heard.logged).toEqual([RELEASED, IN_V7])
  expect(seen.panes).toEqual([])
  // nothing is looked at anymore
  await clock.advance(10_000)
  expect(requests).toHaveLength(4)
  await say($)
  expect(heard.submitted.map(one => one.context)).toEqual([news(RELEASED, IN_V7)])
})

test('a version typed on the line or given in the panel gets the same question and the same news', async ($, on) => {
  const seen = terminal(on)
  const heard = chat(on)
  const requests = answersInTurn(on, [
    LEFT_ON_LINE,
    { ...LEFT, saved: '' },
    { ask: null, missing: '', saved: '', done: true, text: IN_V7 },
    { needs: 'questions', title: 'Release', unsaved: 'nothing was released', saved: '' },
    { ask: { title: 'Release', questions: [{ name: 'Version', ask: 'What version is this release?', required: true }] }, missing: '', saved: '' },
    { ...LEFT, saved: RELEASED },
    { ask: null, missing: '', saved: '', done: true, text: IN_V7 },
  ])

  expect((await release($, 'v6.0.3')).text).toBe(RELEASED + '\nThe questions are in the panel.')
  await heard.clock.advance(0)
  await yes($)
  await say($)
  expect(heard.submitted.at(-1)?.context).toEqual(news(RELEASED, IN_V7))

  await release($, '')
  await heard.clock.advance(0)
  const ui = await $.ui.mount(PANE)
  await ui.input({ key: 'text-0', text: 'v6.0.3' })
  await ui.press({ key: 'next' })
  // the question about the patch comes in the same panel
  expect(await ui.find({ type: 'Text', text: BRING.ask })).toBeDefined()
  expect(seen.panes.map(pane => pane.id)).toEqual(['ask'])
  await ui.press({ key: 'choice-0' })
  await ui.press({ key: 'next' })
  await ui.unmount()
  expect(requests.at(-1)).toEqual({ typed: '', answers: { Version: 'v6.0.3', 'Bring in': 'Yes' }, follow: OUT, ...OWN })
  await say($)
  expect(heard.submitted.at(-1)?.context).toEqual(news(RELEASED, IN_V7))
})

test('closing the panel on the question about a patch says it is not in yet', async () => {
  // The test kit can't close a pane the way a person does, so this runs the panel's own hooks.
  const hooks = ownHooks((event, matcher) => {
    if (matcher.command === 'cadence:cad-release') return 'typed'
    return event === 'ui.close' && matcher.id === 'ask' && 'close'
  })
  const { state } = memory()
  const logged: string[] = []
  const replies = [LEFT_ON_LINE, { ...LEFT, saved: '' }]
  // the panel puts the keyboard on the question last of all
  let isShown = () => {}
  const shown = new Promise<void>(resolve => { isShown = resolve })
  const $ = {
    plugin: { root: '/plugin' },
    state,
    session: { info: async () => ({ platform: 'linux' }), id: async () => 'own' },
    agent: { list: async () => [] },
    env: { get: async () => undefined, set: async () => ({}) },
    clock: { now: async () => 0 },
    process: { run: async () => ({ stdout: JSON.stringify({ ok: true, ...replies.shift() }), stderr: '' }) },
    ui: {
      panes: async () => [],
      open: async () => ({ isPlaced: true }),
      close: async () => {},
      log: (text: string) => logged.push(text),
      focus: async () => {
        isShown()
        return {}
      },
      scroll: async () => ({}),
    },
  }
  const next = async () => ({})

  await hooks['typed']!($, { args: 'v6.0.3', origin: { kind: 'composer' } }, next)
  await shown
  // and then the run that asked has to end
  for (let turn = 0; turn < 100; turn += 1) await undefined
  await hooks['close']!($, { id: 'ask', origin: { kind: 'person' } }, next)
  expect(logged).toEqual(['The panel was closed, so patch-6.0.3 isn\'t in v7 yet.'])
})

test('when the panel cannot take the question about a patch, Claude is asked to ask it', async ($, on) => {
  const seen = terminal(on, false)
  const heard = chat(on)
  on('fs.read', (() => ({ value: '"program" <command> <call> <<\'CADENCE\'' })) as never)
  on('tool.list', (() => ({ value: [{ name: 'AskUserQuestion' }] })) as never)
  const requests = answersInTurn(on, [LEFT_ON_LINE, LEFT_ON_LINE])
  const asked = (text: string) => {
    expect(text).toContain('cad-release box <<')
    expect(text).toContain('{"typed":"v6.0.3","follow":{"version":"v6.0.3","is_out":true}}')
  }

  expect((await release($, 'v6.0.3')).text).toBe(RELEASED)
  await heard.clock.advance(0)
  expect(heard.submitted).toHaveLength(1)
  asked(heard.submitted[0]!.text)

  // other questions are in the panel, and what's shown isn't that nothing was saved
  seen.isPlaced = true
  seen.panes = [{ id: 'ask', isPlaced: true }]
  expect((await release($, 'v6.0.3')).text).toBe(RELEASED)
  await heard.clock.advance(0)
  expect(heard.submitted).toHaveLength(2)
  asked(heard.submitted[1]!.text)
  expect(requests).toHaveLength(2)
})

test('a clash that Claude is to settle goes to it at once, with the step for it', async ($, on) => {
  terminal(on)
  const heard = chat(on)
  on('fs.read', (() => ({ value: '<step name="failed-check">\nNo.\n</step>\n<step name="clash">\nSettle it.\n</step>\nAfter.' })) as never)
  const clashed = 'patch-6.0.3 and v7 clash, and Claude is settling it now.'
  const clash = { patch: 'patch-6.0.3', branch: 'v7', files: ['export.txt'], back: 'patch-6.0.3' }
  answersInTurn(on, [LEFT_ON_LINE, { ...LEFT, saved: '' }, { ask: null, missing: '', saved: '', done: true, text: clashed, clash }])

  await release($, 'v6.0.3')
  await heard.clock.advance(0)
  await yes($)
  await heard.clock.advance(0)
  expect(heard.submitted.map(one => one.text)).toEqual([
    clashed + '\n\nclash: ' + JSON.stringify(clash) + '\n\n<step name="clash">\nSettle it.\n</step>',
  ])
})

test('from a phone or a headless run, /cad-release goes straight to Claude', async ($, on) => {
  terminal(on)
  const called: object[] = []
  const passed: string[] = []
  program(on, request => {
    called.push(request)
    return {}
  })
  on('command.run', ((_: unknown, e: { command: string; args: string }) => {
    passed.push(e.command + ' ' + e.args)
    return {}
  }) as never)
  for (const kind of ['bridge', 'sdk']) await $.command.run({ command: 'cadence:cad-release', args: 'v7.0.0', origin: { kind } } as never)
  expect(passed).toEqual(['cadence:cad-release v7.0.0', 'cadence:cad-release v7.0.0'])
  expect(called).toEqual([])
})

// Claude's call of the program, the way the workflows write it, and an agent's.
const bash = (call: string) => ({ tool: 'Bash' as const, command: '"/cadence/database/target/release/cadence-database" cad-next ' + call + " <<'CADENCE'\n{}\nCADENCE" })

const CLEARED = 'The session was 34% full, so Cadence cleared it.'
const TYPED = "You typed something during this step, and only this conversation has it, so Cadence didn't clear the session."
const CARRIES_ON = "Type /clear when you're ready, and /cad-next 8 carries on."

test("Claude's calls of the program get how full the session is, and nothing while something of Cadence's is at work", async ($, on) => {
  const seen = terminal(on)
  mock.clock(on)
  let percent: number | undefined = 34
  const fills: (string | undefined)[] = []
  on('session.usage', (() => ({ value: { context: { window: 1_000_000, percent } } })) as never)
  on('env.set', ((_: unknown, e: { name: string; value?: string }) => {
    if (e.name === 'CADENCE_SESSION_FILL') fills.push(e.value)
    return { value: {} }
  }) as never)
  on('ui.log', (() => ({ value: undefined })) as never)
  on('tool.call', (() => ({ result: { stdout: '{"ok":true}', stderr: '', interrupted: false } })) as never)
  program(on, () => ({ saved: '', text: 'on its way', lines: [], follow: { version: 'v7.0.0' } }))
  const call = () => $.tool.call(bash('panel'))

  await call()
  // an agent's own call is left alone
  await $.tool.call(bash('agent'))
  await $.tool.call({ ...bash('panel'), agentId: 'a1' })
  expect(fills).toEqual(['34'])

  fills.length = 0
  seen.agents = [{ type: 'cadence:cad-planner', status: 'running' }]
  await call()
  seen.agents = []
  seen.panes = [{ id: 'backlog', isPlaced: true }]
  await call()
  seen.panes = []
  seen.surfaces = []
  await call()
  seen.surfaces = ['terminal']
  percent = undefined
  await call()
  percent = 34
  await $.command.run({ command: 'cadence:cad-release', args: 'v7.0.0', origin: { kind: 'composer' } } as never)
  // closed, and the release is still on its way
  seen.panes = []
  await call()
  expect(fills).toEqual([undefined, undefined, undefined, undefined, undefined])
})

const copyOf = (item: number | string) => '/home/me/.claude/cadence/agents/item-' + item
const COPY = copyOf(33)

// What the program's order says about the agent itself.
const NAMES: Record<string, string> = {
  'cad-planner': 'Planner', 'cad-plan-checker': 'Plan checker', 'cad-executor': 'Builder',
  'cad-reviewer': 'Reviewer', 'page-reviewer': 'Code rules', 'cad-verifier': 'Verifier',
}
const orderFor = ({ role = '' }: { role?: string }) => ({ name: NAMES[role], copy: COPY })

// Stands in for Claude Code starting an agent, which gets its description for an id.
const startsAgents = (on: On) => on('agent.spawn', (_, e) => ({ model: 'opus', agentId: e.description }))

// Starts an agent for this role the way Claude does.
const startAgent = ($: Engine, id: string, role: string, item = 33) =>
  $.agent.spawn({ prompt: promptFor(role, item), subagentType: 'cadence:' + role, description: id } as never)

// Claude Code's shell, which keeps every command it runs.
function shell(on: On) {
  const ran: string[] = []
  on('tool.call', ((_: unknown, e: { command: string }) => {
    ran.push(e.command)
    return { result: { stdout: '{"ok":true}', stderr: '', interrupted: false } }
  }) as never)
  return ran
}

const begin = ($: Engine) => $.session.start({ cwd: '/', surface: null, isInteractive: false })

test("while an agent's copy of the database is set, only Cadence's agents run the program on it", async ($, on) => {
  const seen = terminal(on)
  mock.clock(on)
  program(on, orderFor)
  startsAgents(on)
  const ran = shell(on)
  await begin($)
  seen.copy = COPY
  const saves = bash('agent')
  const runs = async (agentId?: string, call: { tool: 'Bash'; command: string } = saves) => {
    await $.tool.call({ ...call, agentId })
    return ran.at(-1)
  }
  const kept = 'unset CADENCE_COPY\n' + saves.command
  seen.agents = [
    { id: 'ours', type: 'cadence:cad-verifier', status: 'running' },
    { id: 'other', type: 'general-purpose', status: 'running' },
  ]
  expect(await runs()).toBe(kept)
  expect(await runs('other')).toBe(kept)
  expect(await runs('ours')).toBe(saves.command)
  expect(await runs(undefined, { tool: 'Bash', command: 'ls' })).toBe('ls')

  // neither is on the list
  await startAgent($, 'new', 'cad-planner')
  expect(await runs('new')).toBe(saves.command)
  expect(await runs('workflow')).toBe(kept)

  seen.copy = undefined
  for (const agentId of [undefined, 'other', 'ours', 'workflow']) expect(await runs(agentId)).toBe(saves.command)
})

test("a command with the program in it doesn't run when the plugin can't tell whose database it's for", async ($, on) => {
  on('env.get', { name: 'CADENCE_COPY' }, (() => ({ deny: 'not in this session' })) as never)
  terminal(on)
  const ran = shell(on)
  const refused = await $.tool.call(bash('agent'))
  expect(refused.deny).toContain("Cadence couldn't find out whose database this command is for, so it didn't run: ")
  expect(refused.deny).toContain('not in this session')
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect(ran).toEqual(['ls'])
})

test("the plugin's own calls of the program are always about your own database", async ($, on) => {
  terminal(on)
  chat(on)
  const envs: unknown[] = []
  on('process.run', ((_: unknown, e: { init?: { env?: object } }) => {
    envs.push(e.init?.env)
    return { value: { exitCode: 0, stdout: '{"ok":true}', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  }) as never)
  await release($, 'v7.0.0')
  expect(envs).toEqual([{ CADENCE_COPY: '' }])
})

test('a session that an agent started from its shell stays on the copy of that agent', async ($, on) => {
  const seen = terminal(on)
  seen.copy = COPY
  const { clock } = chat(on)
  const envs: unknown[] = []
  on('process.run', ((_: unknown, e: { init?: { env?: object } }) => {
    envs.push(e.init?.env)
    return { value: { exitCode: 0, stdout: JSON.stringify({ ok: true, copy: copyOf(12) }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  }) as never)
  const ran = shell(on)
  await begin($)
  await release($, 'v7.0.0')
  expect(envs).toEqual([{ CADENCE_COPY: COPY }])
  const saves = bash('agent')
  await $.tool.call(saves)
  expect(ran).toEqual([saves.command])

  // it never points anybody at another one, and doesn't take it away either
  expect((await spawn($, 'cadence:cad-planner')).deny).toContain("one of Cadence's agents started this session")
  await clock.advance(3000)
  expect(seen.copy).toBe(COPY)
})

test("after a reload the plugin's own copy isn't taken for one the session started with", async ($, on) => {
  // what it remembered when the session started
  on('state.get', { key: 'inherited' } as never, (() => ({ value: { value: '', version: 1 } })) as never)
  const seen = terminal(on)
  seen.copy = COPY
  mock.clock(on)
  const ran = shell(on)
  await begin($)
  await $.tool.call(bash('agent'))
  expect(ran).toEqual(['unset CADENCE_COPY\n' + bash('agent').command])
})

// What the program answers to an agent's result, and everything the chat shows after that. "a" is one of Cadence's agents.
function handingIn($: Engine, on: On) {
  const seen = terminal(on)
  const { logged } = chat(on)
  seen.copy = COPY
  seen.agents = [
    { id: 'a', type: 'cadence:cad-planner', status: 'running' },
    { id: 'other', type: 'general-purpose', status: 'running' },
  ]
  let stdout = ''
  on('tool.run', (() => ({ result: { stdout, stderr: '', interrupted: false } })) as never)
  on('agent.report', (_, e) => ({ text: e.text }))
  // whether this ended the agent
  const handIn = async (answer: object, by: { agentId?: string } = { agentId: 'a' }, after = '') => {
    stdout = JSON.stringify({ ok: true, saved: 'Saved.', copy: COPY, ...answer }) + '\n' + after
    const ran = await $.tool.run({ ...bash('agent'), ...by } as never)
    return ran.isEnd === true
  }
  const report = async (agentId: string, text: string) =>
    (await $.agent.report({ agentId, text, subagentType: 'cadence:cad-planner', status: 'completed' } as never)).text
  return { logged, handIn, report }
}

const LINES = ['Will be fixed: Task 1: No header.', '2 findings were wrong.']

test('an agent ends once its last result is saved, and the chat shows what the program says about it', async ($, on) => {
  const { logged, handIn } = handingIn($, on)
  expect(await handIn({ chat: LINES })).toBe(false)
  expect(logged).toEqual(LINES)
  logged.length = 0
  expect(await handIn({ chat: LINES, agent_done: true })).toBe(true)
  expect(logged).toEqual(LINES)
  logged.length = 0

  const last = { chat: LINES, agent_done: true }
  expect(await handIn({ ...last, ok: false })).toBe(false)
  expect(await handIn(last, { agentId: 'other' })).toBe(false)
  expect(await handIn(last, {})).toBe(false)
  expect(await handIn(last, { agentId: 'a' }, 'and more')).toBe(false)
  expect(await handIn({ ...last, copy: copyOf(34) })).toBe(false)
  expect(await handIn({ done: true })).toBe(false)
  expect(logged).toEqual([])
})

test('Claude hears that the result of an ended agent is saved, and every other report as it is', async ($, on) => {
  const { handIn, report } = handingIn($, on)
  const none = 'No report was delivered. Ask the agent for it.'
  await handIn({})
  expect(await report('a', none)).toBe(none)
  await handIn({ agent_done: true })
  expect(await report('other', none)).toBe(none)
  expect(await report('a', none)).toBe("Its result is saved, so there's no report to ask it for.")
  // a message woke it up again
  expect(await report('a', 'The README has it.')).toBe('The README has it.')
})

// Gives one answer that read this much. `by` says whose it is, and without an agent it's the session's own.
function answering($: Engine, on: On) {
  let usage: object | null = null
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], usage } as never
  })
  return async (used: object | null, by: { agentId?: string; turnId?: string }) => {
    usage = used
    for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'opus', messageCount: 1, ...by } as never));
  }
}

test("a builder's answers pass on how full it is by what it read, and nobody else's do", async ($, on) => {
  const seen = terminal(on)
  mock.clock(on)
  const fills: (string | undefined)[] = []
  const answers = answering($, on)
  on('session.usage', (() => ({ value: { context: { window: 1_000_000, percent: 34 } } })) as never)
  on('env.set', { name: 'CADENCE_BUILDER_FILL' }, ((_: unknown, e: { value?: string }) => {
    fills.push(e.value)
    return { value: {} }
  }) as never)
  const read = (input_tokens: number) => ({ input_tokens, cache_creation_input_tokens: 40_000, cache_read_input_tokens: 200_000, output_tokens: 500_000 })
  const answer = async (type: string, used: object | null, contextWindowSize?: number, by: { agentId?: string } = { agentId: 'a1' }) => {
    fills.length = 0
    seen.agents = [{ id: 'a1', type, status: 'running', contextWindowSize }]
    await answers(used, by)
    return [...fills]
  }
  const builder = 'cadence:cad-executor-medium'
  expect(await answer(builder, read(9_999), 1_000_000)).toEqual(['24'])
  expect(await answer(builder, read(10_000), 1_000_000)).toEqual(['25'])
  expect(await answer(builder, read(10_000))).toEqual([undefined])
  expect(await answer(builder, null, 1_000_000)).toEqual([undefined])
  expect(await answer('cadence:cad-planner', read(10_000), 1_000_000)).toEqual([])
  // the session's own
  expect(await answer(builder, read(10_000), 1_000_000, {})).toEqual([])
})

const STRIP = {
  plugin: 'cadence', component: 'AbovePrompt', surface: 'terminal',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 20, bodyColumns: 80, scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

// The prompt an agent gets from Claude.
const promptFor = (role: string, item: number) =>
  '"/cadence/cadence-database" cad-next agent <<\'CADENCE\'\n' + JSON.stringify({ role, typed: String(item) }) + '\nCADENCE'

// Cadence's agents, with what they do that the plugin hears, and the strip above the prompt.
function agentsOf($: Engine, on: On) {
  const answer = answering($, on)
  startsAgents(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('env.set', (() => ({ value: {} })) as never)
  // what Claude Code draws there itself
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
  const row = (id: string, type: string, startTime: number, status = 'running') => ({ id, type, startTime, status, contextWindowSize: 100 })
  const starts = async (agentId: string, role: string) => {
    await startAgent($, agentId, role, 36)
    await $.turn.start({ text: promptFor(role, 36), turnId: 't-' + agentId, agentId } as never)
  }
  const answers = (agentId: string, percent: number) =>
    answer({ input_tokens: percent, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 }, { agentId, turnId: 't-' + agentId })
  return { row, starts, answers }
}

// The strip above the prompt as it's drawn now.
async function strip($: Engine) {
  const ui = await $.ui.mount(STRIP)
  const texts = () => ui.findAll({ type: 'Text' })
  // the rows whole, without the spaces at the end of one that has no bar
  const rows = async () => (await texts()).filter(one => one.props?.wrap).map(one => one.text.trimEnd())
  return { ui, texts, rows }
}

// Stands in for the program where only orders and the builder's words are asked for.
function builderSays(on: On) {
  const said = { reply: { ok: true, doing: 'task 3 of 9' } as object, asked: new Set<string>() }
  program(on, (request, argv) => {
    if (argv.at(-1) === 'agent') return orderFor(request)
    said.asked.add(argv.slice(-2).join(' '))
    return said.reply
  })
  return said
}

test('each agent at work has a row above the prompt in the order they started, lined up, until it is gone', async ($, on) => {
  const seen = terminal(on)
  const clock = mock.clock(on)
  const said = builderSays(on)
  const { row, starts, answers } = agentsOf($, on)
  const { ui, texts, rows } = await strip($)
  const reviewer = row('r', 'cadence:cad-reviewer', 1)
  const page = row('p', 'cadence:cad-reviewer', 2)
  const verifier = row('v', 'cadence:cad-verifier-medium', 3)
  const builder = row('b', 'cadence:cad-executor-medium', 4)
  const checker = row('c', 'cadence:cad-plan-checker', 5)
  const other = row('o', 'general-purpose', 0)

  seen.agents = [other]
  await starts('r', 'cad-reviewer')
  expect(await rows()).toEqual([])
  seen.agents = [reviewer, other]
  await clock.advance(1000)
  expect(await rows()).toEqual(['Reviewer'])

  seen.agents = [verifier, other, page, reviewer]
  await starts('p', 'page-reviewer')
  await starts('v', 'cad-verifier')
  await answers('r', 14)
  await answers('p', 9)
  await answers('v', 100)
  expect(await rows()).toEqual([
    'Reviewer                 ██░░░░░░░░  14%',
    'Code rules               █░░░░░░░░░   9%',
    'Verifier                 ██████████ 100%',
  ])
  // all of them in one box, which keeps them lined up on a phone
  const mono = (await ui.findAll({ type: 'Box' })).filter(box => box.props.mono)
  expect(mono.map(box => box.text.match(/Reviewer|Code rules|Verifier/g))).toEqual([['Reviewer', 'Code rules', 'Verifier']])

  seen.agents = [verifier, builder, row('p', 'cadence:cad-reviewer', 2, 'failed'), { ...reviewer, status: 'killed' }]
  await starts('b', 'cad-executor')
  await answers('b', 32)
  await clock.advance(1000)
  expect(await rows()).toEqual([
    'Verifier                 ██████████ 100%',
    'Builder     task 3 of 9  ████░░░░░░  32%',
  ])
  expect((await texts()).slice(-3)).toEqual([
    expect.objectContaining({ text: 'Builder     ', props: expect.objectContaining({ bold: true }) }),
    expect.objectContaining({ text: 'task 3 of 9  ', props: expect.objectContaining({ dimColor: true }) }),
    expect.objectContaining({ text: '████░░░░░░  32%', props: expect.objectContaining({ color: 'green' }) }),
  ])

  // a longer name and longer words make room for themselves in every row
  seen.agents = [builder, checker]
  said.reply = { ok: true, doing: 'committing what was left' }
  await starts('c', 'cad-plan-checker')
  await answers('c', 9)
  await clock.advance(1000)
  expect(await rows()).toEqual([
    'Builder       committing what was left  ████░░░░░░  32%',
    'Plan checker                            █░░░░░░░░░   9%',
  ])
  seen.agents = [other, { ...builder, status: 'completed' }]
  await clock.advance(1000)
  expect(await rows()).toEqual([])
  await ui.unmount()
})

test('a bar is green below 50%, yellow from there and red from 75%', async ($, on) => {
  const seen = terminal(on)
  mock.clock(on)
  program(on, orderFor)
  const { row, starts, answers } = agentsOf($, on)
  const { ui, texts } = await strip($)
  seen.agents = [row('r', 'cadence:cad-reviewer', 1)]
  await starts('r', 'cad-reviewer')
  const colors: unknown[] = []
  for (const percent of [49, 50, 74, 75]) {
    await answers('r', percent)
    colors.push((await texts()).at(-1)?.props?.color)
  }
  expect(colors).toEqual(['green', 'yellow', 'yellow', 'red'])
  await ui.unmount()
})

test('after a reload the rows are there and the old line is gone, and without a terminal there are no rows', async ($, on) => {
  const seen = terminal(on)
  mock.clock(on)
  const { row } = agentsOf($, on)
  const { ui, rows } = await strip($)
  const reload = () => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  seen.agents = [row('r', 'cadence:cad-reviewer-medium', 2), row('p', 'cadence:cad-planner', 1)]
  await reload()
  expect(seen.under).toEqual([undefined])
  expect(await rows()).toEqual(['cadence:cad-planner', 'cadence:cad-reviewer-medium'])
  seen.surfaces = []
  await reload()
  expect(await rows()).toEqual([])
  await ui.unmount()
})

test('a release that cannot draw its panel has the line under the prompt to itself, with the agents above it', async ($, on) => {
  const seen = terminal(on, false)
  const clock = mock.clock(on)
  const { row, starts } = agentsOf($, on)
  const lines = [{ mark: '●', text: 'Checks: 0 of 1 passed' }]
  program(on, (request, argv) => (argv.at(-1) === 'agent' ? orderFor(request) : { saved: '', text: 'on its way', lines, follow: { version: 'v7.0.0' } }))
  const { ui, rows } = await strip($)
  await $.command.run({ command: 'cadence:cad-release', args: 'v7.0.0', origin: { kind: 'composer' } } as never)
  seen.agents = [row('r', 'cadence:cad-reviewer', 1)]
  await starts('r', 'cad-reviewer')
  await clock.advance(1000)
  expect(seen.under.at(-1)).toBe('v7.0.0 · checks: 0 of 1 passed · 0:01')
  expect(await rows()).toEqual(['Reviewer'])
  await ui.unmount()
})

test("the builder's row follows what the program says it's doing", async ($, on) => {
  const seen = terminal(on)
  const clock = mock.clock(on)
  const said = builderSays(on)
  const { row, starts, answers } = agentsOf($, on)
  const { ui, rows } = await strip($)
  const after = async (reply: object) => {
    said.reply = reply
    await clock.advance(1000)
    return rows()
  }
  seen.agents = [row('b', 'cadence:cad-executor-medium', 1)]
  await starts('b', 'cad-executor')
  await answers('b', 22)
  expect(await after({ ok: true, doing: 'task 3 of 9' })).toEqual(['Builder     task 3 of 9  ███░░░░░░░  22%'])
  expect(await after({ ok: true, doing: 'task 4 of 9' })).toEqual(['Builder     task 4 of 9  ███░░░░░░░  22%'])
  expect(await after({ ok: false, detail: 'the database is locked' })).toEqual(['Builder     task 4 of 9  ███░░░░░░░  22%'])
  expect(await after({ ok: true, doing: null })).toEqual(['Builder                  ███░░░░░░░  22%'])
  expect([...said.asked]).toEqual(['doing 36'])
  await ui.unmount()
})

// Stands in for Claude Code, and keeps the prompt of each agent that starts.
function started(on: On) {
  const prompts: string[] = []
  on('agent.spawn', (_, e) => {
    prompts.push(e.prompt)
    return { model: 'opus' }
  })
  return prompts
}

test('an agent of Cadence starts with its whole order under the command, and any other with its own prompt', async ($, on) => {
  terminal(on)
  mock.clock(on)
  const asked: unknown[] = []
  const order = { item: { id: 34 }, copy: COPY, pages: ['a long page\n'.repeat(3000)] }
  program(on, (request, argv) => {
    asked.push([...argv.slice(-2), request])
    return order
  })
  const prompts = started(on)
  const prompt = promptFor('cad-planner', 34)
  await $.agent.spawn({ prompt, subagentType: 'cadence:cad-planner' } as never)
  expect(prompts).toEqual([prompt + '\n\n' + JSON.stringify({ ok: true, ...order })])
  await $.agent.spawn({ prompt, subagentType: 'general-purpose' } as never)
  expect(prompts[1]).toBe(prompt)
  expect(asked).toEqual([['cad-next', 'agent', { role: 'cad-planner', typed: '34' }]])
})

test("an agent the program has no order for doesn't start, and the error says why", async ($, on) => {
  terminal(on)
  program(on, () => ({ ok: false, detail: "Item 34 isn't waiting for cad-planner", hint: 'stop here' }))
  const prompts = started(on)
  const prompt = promptFor('cad-planner', 34)
  const answer = await $.agent.spawn({ prompt, subagentType: 'cadence:cad-planner' } as never)
  expect(answer.deny).toBe("Item 34 isn't waiting for cad-planner\nstop here")
  expect(prompts).toEqual([])
})

test("an agent whose order is too big to pass on doesn't start, and the error says so", async ($, on) => {
  terminal(on)
  on('process.run', (() => ({
    value: { exitCode: 0, stdout: '{"ok":true,"changed":[{"fol', stderr: '', isStdoutTruncated: true, isStderrTruncated: false },
  })) as never)
  on('fs.exists', (() => ({ value: true })) as never)
  const prompts = started(on)
  const prompt = promptFor('cad-verifier', 37)
  const answer = await $.agent.spawn({ prompt, subagentType: 'cadence:cad-verifier' } as never)
  expect(answer.deny).toBe("the program's answer is too big: it's over 4 MB, the most Claude Code passes on")
  expect(prompts).toEqual([])
})

const spawn = ($: Engine, subagentType: string, prompt = promptFor('cad-planner', 33)) =>
  $.agent.spawn({ prompt, subagentType } as never)

test('an agent of Cadence starts once its copy of the database is set, and that goes when nobody is at work', async ($, on) => {
  const seen = terminal(on)
  seen.surfaces = []
  const clock = mock.clock(on)
  program(on, () => ({ copy: COPY }))
  const planner = { id: 'p', type: 'cadence:cad-planner', status: 'running' }
  const atStart: (string | undefined)[] = []
  on('agent.spawn', () => {
    atStart.push(seen.copy)
    seen.agents = [planner]
    return { model: 'opus', agentId: 'p' }
  })
  await spawn($, planner.type)
  expect(atStart).toEqual([COPY])
  await clock.advance(3000)
  expect(seen.copy).toBe(COPY)
  seen.agents = [{ ...planner, status: 'completed' }]
  await clock.advance(1000)
  expect(seen.copy).toBe(undefined)
})

test('the copy stays when the last agent is done while the next one is still being started', async ($, on) => {
  const seen = terminal(on)
  const clock = mock.clock(on)
  program(on, () => ({ copy: COPY }))
  const checker = { id: 'c', type: 'cadence:cad-plan-checker', status: 'running' }
  const reviewer = { id: 'r', type: 'cadence:cad-reviewer', status: 'running' }
  let goOn = () => {}
  const held = new Promise<void>(resolve => { goOn = resolve })
  on('agent.spawn', async (_, e) => {
    if (e.subagentType === reviewer.type) await held
    const agent = e.subagentType === reviewer.type ? reviewer : checker
    seen.agents = [agent]
    return { model: 'opus', agentId: agent.id }
  })
  await spawn($, checker.type)
  const starting = spawn($, reviewer.type)
  seen.agents = []
  await clock.advance(3000)
  expect(seen.copy).toBe(COPY)
  goOn()
  await starting
  await clock.advance(3000)
  expect(seen.copy).toBe(COPY)
})

test("without its copy of the database an agent of Cadence doesn't start, and the error says why", async ($, on) => {
  let set: object = { value: { deny: 'your organization holds it' } }
  on('env.set', { name: 'CADENCE_COPY' }, (() => set) as never)
  terminal(on)
  mock.clock(on)
  let order: object = { copy: COPY }
  program(on, () => order)
  const prompts = started(on)
  const refused = async (prompt?: string) => (await spawn($, 'cadence:cad-planner', prompt)).deny
  const noCopy = "Cadence couldn't give this agent its copy of the database: "
  expect(await refused()).toBe(noCopy + 'your organization holds it')
  set = { deny: 'another plugin holds it' }
  expect(await refused()).toMatch(/^Cadence couldn't give this agent its copy of the database.*another plugin holds it/)
  set = { value: {} }
  order = {}
  expect(await refused()).toBe(noCopy + "its order doesn't say where that is")
  expect(await refused('Plan item 33')).toBe("Its prompt doesn't have the command from /cad-next that names the item, so it didn't start.")
  expect(prompts).toEqual([])
})

test("when the plugin breaks, no agent of Cadence starts, and anybody else's does", async ($, on) => {
  terminal(on)
  mock.clock(on)
  on('process.run', (() => ({
    value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })) as never)
  on('fs.exists', (() => ({ deny: 'the disk is gone' })) as never)
  const prompts = started(on)
  const { deny } = await spawn($, 'cadence:cad-planner')
  expect(deny).toMatch(/^Cadence couldn't give this agent its copy of the database.*the disk is gone/)
  expect(prompts).toEqual([])
  await spawn($, 'general-purpose', 'Look around')
  expect(prompts).toEqual(['Look around'])
})

test("anybody else's agent starts with no copy set", async ($, on) => {
  const seen = terminal(on)
  mock.clock(on)
  const atStart: (string | undefined)[] = []
  on('agent.spawn', () => {
    atStart.push(seen.copy)
    return { model: 'opus', agentId: 'o' }
  })
  await spawn($, 'general-purpose')
  expect(atStart).toEqual([undefined])
  expect(seen.copy).toBe(undefined)
})

// Agents of more than one item that start, get done and are woken up with a message. Each start can be held up.
function wakingUp($: Engine, on: On) {
  const seen = terminal(on)
  const { clock, logged } = chat(on)
  program(on, ({ typed }) => ({ copy: copyOf(typed!) }))
  const at = { seen, clock, logged, held: undefined as Promise<void> | undefined, isListed: true, copies: [] as (string | undefined)[] }
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('agent.spawn', async (_, e) => {
    await at.held
    at.copies.push(seen.copy)
    const id = e.resume?.agentId ?? e.description
    if (at.isListed) seen.agents = [...seen.agents.filter(agent => agent.id !== id), { id, type: e.subagentType, status: 'running' }]
    return { model: 'opus', agentId: id }
  })
  const type = 'cadence:cad-planner'
  const start = (id: string, item: number) =>
    $.agent.spawn({ prompt: promptFor('cad-planner', item), subagentType: type, description: id } as never)
  const wake = (agentId: string, subagentType = type) =>
    $.agent.spawn({ prompt: 'One more thing', subagentType, resume: { agentId } } as never)
  const done = async (id: string) => {
    seen.agents = seen.agents.map(agent => (agent.id === id ? { ...agent, status: 'completed' } : agent))
    await endTurn($, { agentId: id })
    await clock.advance(1000)
  }
  return Object.assign(at, { start, wake, done })
}

const OTHER_ITEM = "An agent of another item is still at work on its own copy of the database. Once it's done, "

test('an agent that a message wakes up has its copy of the database again before it goes on', async ($, on) => {
  const at = wakingUp($, on)
  await at.start('a', 33)
  await at.done('a')
  expect(at.seen.copy).toBe(undefined)
  expect((await at.wake('a')).deny).toBe(undefined)
  expect(at.copies).toEqual([COPY, COPY])
  expect(at.logged).toEqual([])
})

test("an agent isn't woken up while one of another item is at work or being started, and it is after that", async ($, on) => {
  const at = wakingUp($, on)
  await at.start('twelve', 12)
  await at.done('twelve')
  const refused = async () => {
    at.logged.length = 0
    const { deny } = await at.wake('twelve')
    expect(deny).toBe(OTHER_ITEM + 'send the message again.')
    expect(at.logged).toEqual([deny])
    expect(at.seen.copy).toBe(COPY)
  }
  let goOn = () => {}
  at.held = new Promise(resolve => { goOn = resolve })
  const starting = at.start('a', 33)
  await at.clock.settle()
  await refused()
  goOn()
  await starting
  await refused()
  await at.done('a')
  expect((await at.wake('twelve')).deny).toBe(undefined)
  expect(at.seen.copy).toBe(copyOf(12))
})

test("an agent that started and isn't on the list yet keeps its copy until it's listed or its turn ends, and never for good", async ($, on) => {
  const at = wakingUp($, on)
  await at.start('twelve', 12)
  await at.done('twelve')
  const startUnlisted = async () => {
    at.isListed = false
    await at.start('a', 33)
    at.isListed = true
    await at.clock.advance(3000)
    expect((await at.wake('twelve')).deny).toBe(OTHER_ITEM + 'send the message again.')
    expect(at.seen.copy).toBe(COPY)
  }
  const others = at.seen.agents
  await startUnlisted()
  at.seen.agents = [...others, { id: 'a', type: 'cadence:cad-planner', status: 'running' }]
  await at.clock.advance(1000)
  expect(at.seen.copy).toBe(COPY)
  at.seen.agents = others
  await at.clock.advance(1000)
  expect(at.seen.copy).toBe(undefined)

  await startUnlisted()
  await at.done('a')
  expect(at.seen.copy).toBe(undefined)

  await startUnlisted()
  await at.clock.advance(60_000)
  expect(at.seen.copy).toBe(undefined)
  expect((await at.wake('twelve')).deny).toBe(undefined)
})

test("while a woken up agent is at work, one of another item doesn't start and one of its own item does", async ($, on) => {
  const at = wakingUp($, on)
  await at.start('twelve', 12)
  await at.done('twelve')
  await at.wake('twelve')
  expect((await at.start('a', 33)).deny).toBe(OTHER_ITEM + '/cad-next 33 carries on.')
  expect(at.seen.copy).toBe(copyOf(12))
  expect((await at.start('b', 12)).deny).toBe(undefined)
  expect(at.copies).toEqual([copyOf(12), copyOf(12), copyOf(12)])
})

test("an agent whose copy nobody knows anymore isn't woken up, and you hear what carries on", async ($, on) => {
  const at = wakingUp($, on)
  let messages: object = { value: [{ role: 'user', text: promptFor('cad-planner', 33) + '\n\n{}', toolUses: [] }] }
  on('session.messages', (() => messages) as never)
  const refused = async () => {
    at.logged.length = 0
    const { deny } = await at.wake('old')
    expect(at.logged).toEqual([deny])
    return deny
  }
  const unknown = "Cadence doesn't know this agent's copy of the database anymore, so it isn't woken up. "
  expect(await refused()).toBe(unknown + '/cad-next 33 carries on.')
  messages = { value: { deny: 'no transcript' } }
  expect(await refused()).toBe(unknown + '/cad-next carries on.')
  // this one breaks the hook
  messages = { deny: 'the disk is gone' }
  expect(await refused()).toMatch(/^Cadence couldn't give this agent its copy of the database: .*the disk is gone/)
  expect(at.copies).toEqual([])
  expect((await at.wake('other', 'general-purpose')).deny).toBe(undefined)
  expect(at.copies).toEqual([undefined])
})

// A session Claude works in, where `happened` is what you see, what gets cleared and what gets started.
// The test kit can't answer a clear that works, so this runs the panel's own hooks.
function session(on: On) {
  const hooks = ownHooks((event, matcher) =>
    (typeof matcher === 'function' || event === 'tool.run' || matcher.command === NEXT_CALL || matcher.command === 'cadence:cad-next') && event)
  const clock = mock.clock(on)
  const timers: (() => void)[] = []
  const at = {
    happened: [] as string[],
    // why Claude Code won't clear, when it won't
    skip: undefined as string | undefined,
    // what the program says to a typed line
    line: { needs: 'claude', saved: '' },
    // CADENCE_AFTER_CLEAR, each time the program runs
    marks: [] as (string | undefined)[],
  }
  const env: Record<string, string | undefined> = {}
  const $ = {
    plugin: { root: '/cadence' },
    session: {
      id: async () => 'own',
      info: async () => ({ platform: 'linux' }),
      usage: async () => ({ context: { percent: 34 } }),
      surfaces: async () => ['terminal'],
      load: async ({ messages }: { messages: unknown[] }) => {
        at.happened.push(messages.length === 0 ? 'clear' : 'load')
        return { skip: at.skip }
      },
    },
    agent: { list: async () => [{ id: 'a', type: 'cadence:cad-planner', status: 'completed' }] },
    state: memory().state,
    env: { get: async (name: string) => env[name], set: async (name: string, value?: string) => { env[name] = value } },
    clock: { after: (_: number, run: () => void) => timers.push(run) },
    process: {
      run: async (_: string[], { stdin }: { stdin: string }) => {
        at.marks.push(env.CADENCE_AFTER_CLEAR)
        at.happened.push('line ' + JSON.parse(stdin).typed)
        return { stdout: JSON.stringify({ ok: true, ...at.line }), stderr: '' }
      },
    },
    ui: { panes: async () => [], close: async () => {}, log: (text: string) => at.happened.push(text), toast: (text: string) => at.happened.push(text) },
    command: { run: async ({ command, args }: { command: string; args: string }) => at.happened.push(command + ' ' + args) },
  }
  const next = async () => ({})
  const origin = { kind: 'composer' }
  // Claude Code sends a command on as a message, so that's done here too
  const typed = async (args: string) => {
    await hooks['command.run']!($, { command: 'cadence:cad-next', args, origin }, next)
    await hooks['prompt.submit']!($, { text: '/cad-next ' + args, origin, command: { name: 'cadence:cad-next', args } }, next)
    at.happened.length = 0
    at.line = { needs: 'claude', saved: '' }
  }
  const call = (answer: object) =>
    hooks['tool.call']!($, bash('panel'), async () => {
      at.marks.push(env.CADENCE_AFTER_CLEAR)
      return { result: { stdout: JSON.stringify({ ok: true, ...answer }) + '\n' } }
    })
  // an agent's result that's saved, with these lines for the chat
  const handIn = (...chat: string[]) => {
    env.CADENCE_COPY = COPY
    return hooks['tool.run']!($, { ...bash('agent'), agentId: 'a' }, async () =>
      ({ result: { stdout: JSON.stringify({ ok: true, copy: COPY, agent_done: true, chat }) } }))
  }
  const say = (from: object) => hooks['prompt.submit']!($, { text: 'go on', origin: from }, next)
  // the end of Claude's turn, and what's left to do after it
  const end = async (reason = 'answer') => {
    const before = at.happened.length
    await hooks['turn.complete']!($, { answer: '', reason }, next)
    // nothing happens while the turn is still ending
    expect(at.happened).toHaveLength(before)
    timers.splice(0).forEach(run => run())
    await clock.settle()
  }
  // what one call that reaches a safe point, and the end of its turn, come to
  const clears = async (saved = '', point: object = { clears: true, item: '8' }) => {
    at.happened.length = 0
    await call({ saved, done: true, safe_point: point })
    await end()
    return at.happened
  }
  return Object.assign(at, { typed, call, handIn, say, end, clears })
}

test('a safe point clears once the turn is over, shows the lines again and goes on with the item', async (_, on) => {
  const at = session(on)
  at.line = { needs: 'claude', saved: 'Switched to v7' }
  await at.typed('8')
  expect(await at.clears('Saved 5 tasks for item 8.')).toEqual(['clear', CLEARED, 'Switched to v7', 'Saved 5 tasks for item 8.', 'line 8', 'cadence:cad-next 8'])

  // after a merge there's nothing left to start
  await at.typed('8')
  expect(await at.clears('Item 8 is finished and merged into v7.\n\nMet: It works - It does.', { clears: true })).toEqual(
    ['clear', CLEARED, 'Item 8 is finished and merged into v7.', '', 'Met: It works - It does.'],
  )
})

test("an agent's lines come back after a clear, between the other lines of that step", async (_, on) => {
  const at = session(on)
  await at.typed('8')
  await at.call({ saved: 'Trying to prove 3 findings wrong.' })
  await at.handIn(...LINES)
  // nothing to say, so no blank line comes back
  await at.handIn()
  expect(await at.clears('Item 8 is built.')).toEqual(
    ['clear', CLEARED, 'Trying to prove 3 findings wrong.', ...LINES, 'Item 8 is built.', 'line 8', 'cadence:cad-next 8'],
  )
})

test('what Cadence starts after its own clear is marked, and what you run yourself is not', async (_, on) => {
  const at = session(on)
  await at.typed('8')
  await at.clears()
  await at.call({})
  await at.typed('8')
  // what you type, Claude's call at the safe point, the line after the clear, Claude's first call after it, what you type again
  expect(at.marks).toEqual([undefined, undefined, '1', '1', undefined])
})

test("an epic's run clears at the call that has the answer to Start, and the stories' lines come back", async (_, on) => {
  const at = session(on)
  await at.typed('epic 1')
  await at.call({ saved: 'Saved item 1: Write CSV\nSaved item 2: Write PDF', ask: { title: 'Break up epic 1', questions: [] } })
  expect(await at.clears('', { clears: true, item: '1' })).toEqual(['clear', CLEARED, 'Saved item 1: Write CSV', 'Saved item 2: Write PDF', 'line 1', 'cadence:cad-next 1'])
})

test('something typed during the step leaves the clear to you', async (_, on) => {
  const at = session(on)
  for (const kind of ['composer', 'bridge']) {
    await at.typed('8')
    await at.say({ kind })
    expect(await at.clears()).toEqual([TYPED + ' ' + CARRIES_ON])
  }
  await at.typed('8')
  await at.say({ kind: 'composer' })
  expect(await at.clears('', { clears: true })).toEqual([TYPED + " Type /clear when you're ready, and /cad-next for what comes next."])

  // typed before /cad-next, or through a channel you connected, holds nothing back
  await at.say({ kind: 'composer' })
  await at.typed('8')
  await at.say({ kind: 'channel', server: 'discord' })
  expect((await at.clears())[0]).toBe('clear')

  // typed before a safe point that didn't clear is behind it, and so are the lines of the calls before
  await at.typed('8')
  await at.call({ saved: 'Planning item 8.' })
  await at.say({ kind: 'composer' })
  await at.call({ saved: 'Building item 8: 0 of 5 tasks are done.', safe_point: { clears: false, item: '8' } })
  expect(await at.clears('Item 8 is built. The review comes next.')).toEqual(
    ['clear', CLEARED, 'Building item 8: 0 of 5 tasks are done.', 'Item 8 is built. The review comes next.', 'line 8', 'cadence:cad-next 8'],
  )
})

test('after Escape, an answer that never came or a refused clear you read why, and nothing starts', async (_, on) => {
  const at = session(on)
  const ended = async (reason: string) => {
    await at.typed('8')
    await at.call({ saved: '', done: true, safe_point: { clears: true, item: '8' } })
    await at.end(reason)
    return at.happened
  }
  expect(await ended('aborted')).toEqual(["You pressed Escape, so Cadence didn't clear the session. " + CARRIES_ON])
  for (const reason of ['error', 'refusal'])
    expect(await ended(reason)).toEqual(["Claude's last answer never came, so Cadence didn't clear the session. " + CARRIES_ON])
  at.skip = 'a hook holds it'
  expect(await ended('answer')).toEqual(['clear', "Claude Code didn't clear the session: a hook holds it", 'Everything is saved. ' + CARRIES_ON])
})

// Claude's turns in a session that fills up, and every message they show.
function filling(on: On) {
  const at = Object.assign(terminal(on), { percent: undefined as number | undefined, shown: [] as { text: string; timeoutMs?: number }[] })
  on('session.usage', (() => ({ value: { context: { window: 1_000_000, percent: at.percent } } })) as never)
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('ui.toast', ((_: unknown, { text, timeoutMs }: { text: string; timeoutMs?: number }) => {
    at.shown.push({ text, timeoutMs })
    return { value: undefined }
  }) as never)
  return at
}

const endTurn = ($: Engine, more: object = {}) => $.turn.complete({ answer: '', reason: 'answer', ...more } as never)
const reminder = (percent: number) => ({ text: 'The session is ' + percent + '% full. Consider /clear to start fresh.', timeoutMs: 15_000 })

test('a reminder comes at 33%, then each time the session is 10 points fuller, and starts over after a clear or under 33%', async ($, on) => {
  const at = filling(on)
  const shownAt = async (...percents: (number | undefined)[]) => {
    at.shown.length = 0
    for (const percent of percents) {
      at.percent = percent
      await endTurn($)
    }
    return at.shown
  }
  expect(await shownAt(undefined, 32, 33, 42, 45, 54, 55)).toEqual([reminder(33), reminder(45), reminder(55)])
  at.session = 'after a clear'
  expect(await shownAt(40, 49)).toEqual([reminder(40)])
  expect(await shownAt(20, 33)).toEqual([reminder(33)])
})

test('the reminders start over when a step in the middle of a turn is under 33%', async ($, on) => {
  const at = filling(on)
  on('turn.step', async function* (_, e) {
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] } as never
  })
  at.percent = 80
  await endTurn($)
  at.percent = 20
  for await (const _ of $.turn.step({ turnId: 't1', index: 0, model: 'opus', messageCount: 1 } as never));
  at.percent = 38
  await endTurn($)
  expect(at.shown).toEqual([reminder(80), reminder(38)])
})

test("a reminder waits for Cadence's agents and for an answer of Claude's own", async ($, on) => {
  const at = filling(on)
  at.percent = 35
  at.agents = [{ type: 'cadence:cad-executor', status: 'running' }]
  await endTurn($)
  at.agents = [{ type: 'cadence:cad-executor', status: 'completed' }]
  await endTurn($, { agentId: 'a1' })
  await endTurn($, { reason: 'aborted' })
  expect(at.shown).toEqual([])
  at.percent = 36
  await endTurn($)
  expect(at.shown).toEqual([reminder(36)])
})

// The kit runs each register apart from this file, so they can't share anything.
const HEADROOM_AND_ANOTHER = [
  {
    name: 'headroom',
    register: (on: On) => {
      on('turn.complete', async ($, e, next) => {
        $.ui.toast('Headroom: time to clear')
        await $.command.run({ command: 'clear' })
        return next(e)
      })
    },
  },
  {
    name: 'another',
    register: (on: On) => {
      on('turn.complete', async ($, e, next) => {
        $.ui.toast('Another message')
        await $.command.run({ command: 'compact' })
        return next(e)
      })
    },
  },
]

test('Headroom shows nothing and runs nothing, and another plugin does both', { plugins: HEADROOM_AND_ANOTHER }, async ($, on) => {
  const at = filling(on)
  const ran: string[] = []
  on('command.run', (_, e) => {
    ran.push(e.command)
    return {}
  })
  at.percent = 35
  await endTurn($)
  expect(at.shown.map(one => one.text).sort()).toEqual(['Another message', reminder(35).text])
  expect(ran).toEqual(['compact'])
})
