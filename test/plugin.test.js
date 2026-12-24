const { expect } = require('chai')
const EventEmitter = require('events')
const pluginFactory = require('../dist/').default
const { SEND_GAP_MS } = require('../dist/protocol')
const wait = (ms) => new Promise(r => setTimeout(r, ms))

function createMockApp() {
  const app = new EventEmitter()
  app.emitted = []
  app.emittedRaw = []
  const origEmit = app.emit.bind(app)
  app.emit = function (event, ...args) {
    if (event === 'nmea2000JsonOut') {
      app.emitted.push(args[0])
    }
    if (event === 'nmea2000out') {
      app.emittedRaw.push(args[0])
    }
    return origEmit(event, ...args)
  }
  app.debug = () => {}
  app.error = () => {}
  app.setPluginStatus = () => {}
  app.setPluginError = () => {}
  app.emitPropertyValue = () => {}
  app.removeListener = app.off.bind(app)
  return app
}

function createMockRouter() {
  const routes = { get: {}, post: {} }
  const middleware = []
  const router = {
    get: (path, handler) => { routes.get[path] = handler },
    post: (path, handler) => { routes.post[path] = handler },
    use: (fn) => { middleware.push(fn) },
    _routes: routes,
    _middleware: middleware
  }
  return router
}

function createMockReq(method, body) {
  return {
    method,
    body,
    headers: { 'content-type': 'application/json' }
  }
}

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status: function (code) { res.statusCode = code; return res },
    json: function (data) { res.body = data; return res }
  }
  return res
}

describe('Plugin lifecycle', () => {
  it('creates plugin with correct id and name', () => {
    const app = createMockApp()
    const plugin = pluginFactory(app)
    expect(plugin.id).to.equal('signalk-garmin-keypad')
    expect(plugin.name).to.equal('Garmin GNX Keypad')
  })

  it('starts and stops without errors', () => {
    const app = createMockApp()
    const plugin = pluginFactory(app)
    plugin.start({ sourceAddress: 0 })
    plugin.stop()
  })

  it('registers custom PGN definitions on start', () => {
    const app = createMockApp()
    let registeredPgns = null
    app.emitPropertyValue = (key, value) => {
      if (key === 'canboat-custom-pgns') registeredPgns = value
    }
    const plugin = pluginFactory(app)
    plugin.start({ sourceAddress: 0 })
    expect(registeredPgns).to.not.be.null
    expect(registeredPgns.PGNs).to.be.an('array')
    expect(registeredPgns.PGNs.length).to.be.greaterThan(0)
    plugin.stop()
  })

  it('has a configuration schema', () => {
    const app = createMockApp()
    const plugin = pluginFactory(app)
    expect(plugin.schema).to.be.an('object')
    expect(plugin.schema.properties.sourceAddress).to.exist
  })
})

describe('REST API endpoints', () => {
  let app, plugin, router

  beforeEach(() => {
    app = createMockApp()
    plugin = pluginFactory(app)
    router = createMockRouter()
    plugin.registerWithRouter(router)
    plugin.start({ sourceAddress: 5, groupId: '80d99efc', displayCount: 3 })
  })

  afterEach(() => {
    plugin.stop()
  })

  describe('GET /state', () => {
    it('returns current state', () => {
      const res = createMockRes()
      router._routes.get['/state']({}, res)
      expect(res.body.sleeping).to.equal(false)
    })
  })

  describe('POST /preset/select', () => {
    it('emits PGN 61184 with select preset fields', () => {
      const res = createMockRes()
      router._routes.post['/preset/select'](createMockReq('POST', { index: 0 }), res)
      expect(res.body).to.deep.equal({ ok: true })
      expect(app.emitted).to.have.length(1)

      const pgn = app.emitted[0]
      expect(pgn.pgn).to.equal(61184)
      expect(pgn.src).to.equal(5)
      expect(pgn['Command']).to.equal(0x84)
      expect(pgn['Preset Index']).to.equal(0)
    })

    it('returns 400 for invalid index', () => {
      const res = createMockRes()
      router._routes.post['/preset/select'](createMockReq('POST', { index: 5 }), res)
      expect(res.statusCode).to.equal(400)
    })

    it('returns 400 for missing index', () => {
      const res = createMockRes()
      router._routes.post['/preset/select'](createMockReq('POST', {}), res)
      expect(res.statusCode).to.equal(400)
    })
  })

  describe('POST /preset/save', () => {
    it('emits save preset command', () => {
      const res = createMockRes()
      router._routes.post['/preset/save'](createMockReq('POST', { index: 2 }), res)
      expect(res.body).to.deep.equal({ ok: true })

      const pgn = app.emitted[0]
      expect(pgn['Command']).to.equal(0x85)
      expect(pgn['Preset Index']).to.equal(2)
    })
  })

  describe('POST /page', () => {
    it('emits page next command', () => {
      const res = createMockRes()
      router._routes.post['/page'](createMockReq('POST', { direction: 'next' }), res)
      expect(res.body).to.deep.equal({ ok: true })

      const pgn = app.emitted[0]
      expect(pgn['Command']).to.equal(0x49)
      expect(pgn['Direction']).to.equal(0)
    })

    it('emits page previous command', () => {
      const res = createMockRes()
      router._routes.post['/page'](createMockReq('POST', { direction: 'previous' }), res)
      expect(app.emitted[0]['Direction']).to.equal(1)
    })

    it('returns 400 for invalid direction', () => {
      const res = createMockRes()
      router._routes.post['/page'](createMockReq('POST', { direction: 'left' }), res)
      expect(res.statusCode).to.equal(400)
    })
  })

  describe('POST /power', () => {
    it('emits sleep command via PGN 126720', () => {
      const res = createMockRes()
      router._routes.post['/power'](createMockReq('POST', { action: 'sleep' }), res)
      expect(res.body).to.deep.equal({ ok: true })
      expect(app.emitted).to.have.length(1)

      const pgn = app.emitted[0]
      expect(pgn.pgn).to.equal(126720)
    })

    it('updates sleeping state', () => {
      const res = createMockRes()
      router._routes.post['/power'](createMockReq('POST', { action: 'sleep' }), res)

      const stateRes = createMockRes()
      router._routes.get['/state']({}, stateRes)
      expect(stateRes.body.sleeping).to.equal(true)
    })

    it('returns 400 for invalid action', () => {
      const res = createMockRes()
      router._routes.post['/power'](createMockReq('POST', { action: 'restart' }), res)
      expect(res.statusCode).to.equal(400)
    })
  })

  describe('GET /state (extended fields)', () => {
    it('includes displayCount and activeDisplay', () => {
      const stateRes = createMockRes()
      router._routes.get['/state']({}, stateRes)
      expect(stateRes.body).to.have.property('displayCount')
      expect(stateRes.body).to.have.property('activeDisplay')
      expect(stateRes.body.displayCount).to.be.a('number')
      expect(stateRes.body.activeDisplay).to.be.a('number')
    })
  })

  describe('POST /display/cycle', () => {
    it('cycles down (increments display index)', () => {
      const res = createMockRes()
      router._routes.post['/display/cycle'](createMockReq('POST', { direction: 'down' }), res)
      expect(res.body.ok).to.equal(true)
      expect(res.body.displayIndex).to.equal(1)
    })

    it('cycles up (wraps to last display)', () => {
      const res = createMockRes()
      router._routes.post['/display/cycle'](createMockReq('POST', { direction: 'up' }), res)
      expect(res.body.ok).to.equal(true)
      expect(res.body.displayIndex).to.equal(2)
    })

    it('returns 400 for invalid direction', () => {
      const res = createMockRes()
      router._routes.post['/display/cycle'](createMockReq('POST', { direction: 'left' }), res)
      expect(res.statusCode).to.equal(400)
    })
  })

  describe('integer validation', () => {
    it('/preset/select rejects non-integer index', () => {
      const res = createMockRes()
      router._routes.post['/preset/select'](createMockReq('POST', { index: 1.5 }), res)
      expect(res.statusCode).to.equal(400)
    })

    it('/preset/save rejects non-integer index', () => {
      const res = createMockRes()
      router._routes.post['/preset/save'](createMockReq('POST', { index: 0.5 }), res)
      expect(res.statusCode).to.equal(400)
    })
  })
})


// Builds a PGN 126720 0xe5 property message as canboatjs would decode it.
function propMsg(name, value, seq, fp = [0xf9, 0xa9], group = '80d99efc', src = 10) {
  const payload = Buffer.concat([
    Buffer.from('080a0a0501030d' + group + '081f', 'hex'),
    Buffer.from([name.length + 1]), Buffer.from(name + '\0', 'ascii'),
    Buffer.from([0x23, 0x09, 0x01, value]),
    Buffer.from([0x2e, 0x80, 0xb0, fp[0], fp[1], 0x8e + (seq & 7) * 0x10, seq >> 3])
  ])
  return { pgn: 126720, src, fields: { manufacturerCode: 229, command: 0xe5, payload } }
}

function trailer(pgn) {
  const p = pgn['Payload']
  if (p[p.length - 9] === 0x2f && p[p.length - 8] === 0x07) {
    const t = p.slice(p.length - 9)
    const v = (t[6] & 0x7f) | ((t[7] & 0x7f) << 7) | (t[8] << 14)
    return { fp: [t[4], t[5]], seq: v >> 4 }
  }
  const t = p.slice(p.length - 7)
  return { fp: [t[3], t[4]], seq: (t[6] << 3) | ((t[5] - 0x8e) >> 4) }
}

describe('protocol state handling', () => {
  let app, plugin, router
  const post = (path, body) => {
    const res = createMockRes()
    router._routes.post[path](createMockReq('POST', body), res)
    return res
  }
  const state = () => {
    const res = createMockRes()
    router._routes.get['/state']({}, res)
    return res.body
  }
  const runMiddleware = (req) => {
    const res = createMockRes()
    let passed = false
    router._middleware[0](req, res, () => { passed = true })
    return { res, passed }
  }

  beforeEach(() => {
    app = createMockApp()
    plugin = pluginFactory(app)
    router = createMockRouter()
    plugin.registerWithRouter(router)
  })
  afterEach(() => plugin.stop())

  it('refuses property commands until a group ID is known', () => {
    plugin.start({})
    expect(post('/power', { action: 'sleep' }).statusCode).to.equal(503)
    expect(app.emitted).to.have.length(0)
  })

  it('discovers group ID only from messages with a valid GNX header', () => {
    plugin.start({})
    const bad = propMsg('gnx_sleep_mode_id', 1, 5)
    bad.fields.payload[0] = 0x09
    app.emit('N2KAnalyzerOut', bad)
    expect(post('/power', { action: 'sleep' }).statusCode).to.equal(503)
    app.emit('N2KAnalyzerOut', propMsg('gnx_sleep_mode_id', 1, 5))
    expect(post('/power', { action: 'sleep' }).body).to.deep.equal({ ok: true })
  })

  it('does not reuse a group ID from a previous start', () => {
    plugin.start({ groupId: '80d99efc' })
    plugin.stop()
    plugin.start({})
    expect(post('/power', { action: 'sleep' }).statusCode).to.equal(503)
  })

  it('rejects POSTs with 503 after stop', () => {
    plugin.start({ groupId: '80d99efc' })
    plugin.stop()
    const { res, passed } = runMiddleware(createMockReq('POST', { action: 'sleep' }))
    expect(passed).to.equal(false)
    expect(res.statusCode).to.equal(503)
    plugin.start({ groupId: '80d99efc' })
    expect(runMiddleware(createMockReq('POST', {})).passed).to.equal(true)
  })

  it('accepts a 0x-prefixed group ID and fingerprint from config', () => {
    plugin.start({ groupId: '0x80d99efc', fingerprint: '0xF9A9' })
    post('/power', { action: 'sleep' })
    expect(app.emitted[0]['Payload'].slice(7, 11).toString('hex')).to.equal('80d99efc')
    expect(trailer(app.emitted[0]).fp).to.deep.equal([0xf9, 0xa9])
  })

  it('tracks fingerprint per property and ignores other groups', async () => {
    plugin.start({ groupId: '80d99efc' })
    app.emit('N2KAnalyzerOut', propMsg('gnx_sleep_mode_id', 1, 40, [0x11, 0x22]))
    app.emit('N2KAnalyzerOut', propMsg('gnx_selected_disp', 0, 70, [0x33, 0x44]))
    app.emit('N2KAnalyzerOut', propMsg('gnx_selected_disp', 0, 900, [0x55, 0x66], 'deadbeef'))
    post('/power', { action: 'sleep' })
    post('/display/select', { index: 1 })
    await wait(SEND_GAP_MS * 2)
    expect(trailer(app.emitted[0])).to.deep.equal({ fp: [0x11, 0x22], seq: 41 })
    expect(trailer(app.emitted[1])).to.deep.equal({ fp: [0x33, 0x44], seq: 71 })
  })

  it('syncs from a display NACK with a counter above 1023 (2f 07 trailer)', () => {
    plugin.start({ groupId: '80d99efc' })
    // Exact gnx_selected_disp broadcast captured from the live displays.
    const payload = Buffer.concat([
      Buffer.from('080a0a0501030d80d99efc081f12', 'hex'),
      Buffer.from('gnx_selected_disp\0', 'ascii'),
      Buffer.from('230901022f07e4b1f9a9fe8101', 'hex')
    ])
    app.emit('N2KAnalyzerOut', { pgn: 126720, src: 8, fields: { manufacturerCode: 229, command: 0xe5, payload } })
    expect(state().activeDisplay).to.equal(2)
    post('/display/select', { index: 0 })
    expect(trailer(app.emitted[0])).to.deep.equal({ fp: [0xf9, 0xa9], seq: 1040 })
  })

  it('ignores invalid counter bytes instead of wrapping to 1023', () => {
    plugin.start({ groupId: '80d99efc' })
    const msg = propMsg('gnx_sleep_mode_id', 1, 10)
    const p = msg.fields.payload
    p[p.length - 2] = 0x00
    app.emit('N2KAnalyzerOut', msg)
    post('/power', { action: 'sleep' })
    expect(trailer(app.emitted[0]).seq).to.equal(0)
  })

  it('reads the counter at fixed offsets even with trailing padding', () => {
    plugin.start({ groupId: '80d99efc' })
    const msg = propMsg('gnx_sleep_mode_id', 1, 10)
    msg.fields.payload = Buffer.concat([msg.fields.payload, Buffer.from([0xff, 0xff])])
    app.emit('N2KAnalyzerOut', msg)
    post('/power', { action: 'sleep' })
    expect(trailer(app.emitted[0]).seq).to.equal(11)
  })

  it('a newer command cancels the pending retry of an older one', (done) => {
    plugin.start({ groupId: '80d99efc' })
    post('/power', { action: 'sleep' })
    post('/power', { action: 'wake' })
    setTimeout(() => {
      // sleep, wake, wake-retry — no late sleep retry
      const values = app.emitted.map(p => p['Payload'][13 + 1 + 17 + 1 + 3])
      expect(values).to.deep.equal([0, 1, 1])
      done()
    }, 300)
  })

  it('keeps the target display when the first attempt is NACKed and a retry is pending', () => {
    plugin.start({ groupId: '80d99efc', displayCount: 3 })
    post('/display/cycle', { direction: 'down' })
    app.emit('N2KAnalyzerOut', propMsg('gnx_selected_disp', 0, 20))
    expect(state().activeDisplay).to.equal(1)
    expect(post('/display/cycle', { direction: 'down' }).body.displayIndex).to.equal(2)
  })

  it('refuses display cycling when the display count is unknown', () => {
    plugin.start({ groupId: '80d99efc' })
    expect(post('/display/cycle', { direction: 'down' }).statusCode).to.equal(409)
  })

  it('rejects display index above 255 when count is unknown', () => {
    plugin.start({ groupId: '80d99efc' })
    expect(post('/display/select', { index: 256 }).statusCode).to.equal(400)
  })
})

describe('backlight and color', () => {
  let app, plugin, router
  const post = (path, body) => {
    const res = createMockRes()
    router._routes.post[path](createMockReq('POST', body), res)
    return res
  }
  const state = () => {
    const res = createMockRes()
    router._routes.get['/state']({}, res)
    return res.body
  }
  const sentValue = (pgn) => {
    const p = pgn['Payload']
    return { name: p.toString('ascii', 14, 14 + p[13] - 1), value: p[14 + p[13] + 3] }
  }

  beforeEach(() => {
    app = createMockApp()
    plugin = pluginFactory(app)
    router = createMockRouter()
    plugin.registerWithRouter(router)
  })
  afterEach(() => plugin.stop())

  it('reports unknown backlight, brightness and color until seen', () => {
    plugin.start({ groupId: '80d99efc' })
    expect(state()).to.include({ backlight: null, brightness: null, color: null })
  })

  it('tracks backlight, brightness and color from display broadcasts', () => {
    plugin.start({ groupId: '80d99efc' })
    app.emit('N2KAnalyzerOut', propMsg('gnx_intensity_state_id', 1, 10))
    app.emit('N2KAnalyzerOut', propMsg('gnx_intensity_id', 70, 10))
    app.emit('N2KAnalyzerOut', propMsg('gnx_color_id', 3, 10))
    expect(state()).to.include({ backlight: 1, brightness: 70, color: 3 })
  })

  it('sets backlight level and color', async () => {
    plugin.start({ groupId: '80d99efc' })
    expect(post('/backlight', { level: 2 }).body).to.deep.equal({ ok: true, level: 2 })
    expect(post('/color', { color: 5 }).body).to.deep.equal({ ok: true, color: 5 })
    await wait(SEND_GAP_MS * 2)
    expect(app.emitted.map(sentValue)).to.deep.equal([
      { name: 'gnx_intensity_state_id', value: 2 },
      { name: 'gnx_color_id', value: 5 }
    ])
    expect(state()).to.include({ backlight: 2, color: 5 })
  })

  it('setting brightness also switches the backlight to dim, like the keypad', async () => {
    plugin.start({ groupId: '80d99efc' })
    app.emit('N2KAnalyzerOut', propMsg('gnx_intensity_state_id', 0, 10))
    expect(post('/brightness', { percent: 40 }).body).to.deep.equal({ ok: true, percent: 40 })
    await wait(SEND_GAP_MS * 2)
    expect(app.emitted.map(sentValue)).to.deep.equal([
      { name: 'gnx_intensity_id', value: 40 },
      { name: 'gnx_intensity_state_id', value: 1 }
    ])
    expect(state()).to.include({ backlight: 1, brightness: 40 })
  })

  it('spaces consecutive messages so a small CAN transmit queue does not drop frames', async () => {
    plugin.start({ groupId: '80d99efc' })
    app.emit('N2KAnalyzerOut', propMsg('gnx_intensity_state_id', 0, 10))
    const times = []
    app.on('nmea2000JsonOut', () => times.push(Date.now()))
    post('/brightness', { percent: 40 })
    expect(app.emitted).to.have.length(1) // first message goes out at once
    await wait(SEND_GAP_MS * 2)
    expect(app.emitted).to.have.length(2)
    expect(times[1] - times[0]).to.be.at.least(SEND_GAP_MS - 5)
  })

  it('drops queued messages on stop', async () => {
    plugin.start({ groupId: '80d99efc' })
    app.emit('N2KAnalyzerOut', propMsg('gnx_intensity_state_id', 0, 10))
    post('/brightness', { percent: 40 })
    plugin.stop()
    await wait(SEND_GAP_MS * 2)
    expect(app.emitted).to.have.length(1)
  })

  it('does not resend the dim level when the backlight is already dim', () => {
    plugin.start({ groupId: '80d99efc' })
    app.emit('N2KAnalyzerOut', propMsg('gnx_intensity_state_id', 1, 10))
    post('/brightness', { percent: 40 })
    expect(app.emitted.map(sentValue)).to.deep.equal([{ name: 'gnx_intensity_id', value: 40 }])
  })

  it('cycles backlight full -> dim -> off -> full like the keypad button', () => {
    plugin.start({ groupId: '80d99efc' })
    app.emit('N2KAnalyzerOut', propMsg('gnx_intensity_state_id', 1, 10))
    expect(post('/backlight/cycle', {}).body).to.deep.equal({ ok: true, level: 2 })
    expect(post('/backlight/cycle', {}).body).to.deep.equal({ ok: true, level: 0 })
    expect(post('/backlight/cycle', {}).body).to.deep.equal({ ok: true, level: 1 })
  })

  it('cycles from full when the backlight level is unknown', () => {
    plugin.start({ groupId: '80d99efc' })
    expect(post('/backlight/cycle', {}).body).to.deep.equal({ ok: true, level: 1 })
  })

  it('validates input', () => {
    plugin.start({ groupId: '80d99efc' })
    for (const level of [3, -1, 1.5, '1', undefined]) expect(post('/backlight', { level }).statusCode).to.equal(400)
    for (const percent of [0, 5, 55, 110, '50', undefined]) expect(post('/brightness', { percent }).statusCode).to.equal(400)
    for (const color of [7, -1, 2.5, 'red', undefined]) expect(post('/color', { color }).statusCode).to.equal(400)
    expect(app.emitted).to.have.length(0)
  })

  it('refuses commands until a group ID is known', () => {
    plugin.start({})
    expect(post('/backlight', { level: 1 }).statusCode).to.equal(503)
    expect(post('/backlight/cycle', {}).statusCode).to.equal(503)
    expect(post('/brightness', { percent: 50 }).statusCode).to.equal(503)
    expect(post('/color', { color: 1 }).statusCode).to.equal(503)
    expect(app.emitted).to.have.length(0)
  })

  it('syncs a counter written by a display (non-0xe nibble) before sending', () => {
    plugin.start({ groupId: '80d99efc' })
    // gnx_intensity_id last set from a display menu: 2f 07 trailer, fp 8afb, counter 3182, nibble 6
    const name = 'gnx_intensity_id'
    const payload = Buffer.concat([
      Buffer.from('080a0a0501030d80d99efc081f', 'hex'),
      Buffer.from([name.length + 1]), Buffer.from(name + '\0', 'ascii'),
      Buffer.from('230901642f07c5b08afbe68d03', 'hex')
    ])
    app.emit('N2KAnalyzerOut', { pgn: 126720, src: 8, fields: { manufacturerCode: 229, command: 0xe5, payload } })
    post('/brightness', { percent: 90 })
    expect(trailer(app.emitted[0])).to.deep.equal({ fp: [0x8a, 0xfb], seq: 3183 })
  })
})
