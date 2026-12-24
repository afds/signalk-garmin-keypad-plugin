const { expect } = require('chai')
const {
  buildSelectPreset,
  buildSavePreset,
  buildPageNav,
  buildSleepWake,
  buildDisplaySelect,
  resetCounters,
  setGroupId,
  decodeCounter,
  ensureCounterAbove,
  parsePropertyPayload
} = require('../dist/n2k')

setGroupId(Buffer.from('80d99efc', 'hex'))

describe('PGN 61184 button event builders', () => {
  describe('buildSelectPreset', () => {
    it('returns PGN object with correct fields', () => {
      const pgn = buildSelectPreset(0)
      expect(pgn.pgn).to.equal(61184)
      expect(pgn.dst).to.equal(255)
      expect(pgn.prio).to.equal(7)
      expect(pgn['Manufacturer Code']).to.equal(229)
      expect(pgn['Industry Code']).to.equal(4)
      expect(pgn['Command']).to.equal(0x84)
      expect(pgn['Product ID']).to.equal(0x17)
      expect(pgn['Unknown 1']).to.equal(0x02)
      expect(pgn['Unknown 2']).to.equal(0x02)
      expect(pgn['Preset Index']).to.equal(0)
    })

    it('sets correct preset index', () => {
      expect(buildSelectPreset(3)['Preset Index']).to.equal(3)
    })

    it('uses provided source address', () => {
      expect(buildSelectPreset(0, 42).src).to.equal(42)
    })

    it('throws for invalid preset index', () => {
      expect(() => buildSelectPreset(4)).to.throw()
      expect(() => buildSelectPreset(-1)).to.throw()
    })

    it('throws for non-integer preset index', () => {
      expect(() => buildSelectPreset(1.5)).to.throw()
      expect(() => buildSelectPreset(NaN)).to.throw()
    })
  })

  describe('buildSavePreset', () => {
    it('returns PGN object with command 0x85', () => {
      const pgn = buildSavePreset(0)
      expect(pgn.pgn).to.equal(61184)
      expect(pgn['Command']).to.equal(0x85)
      expect(pgn['Preset Index']).to.equal(0)
    })

    it('sets correct preset index', () => {
      expect(buildSavePreset(2)['Preset Index']).to.equal(2)
    })

    it('throws for invalid preset index', () => {
      expect(() => buildSavePreset(4)).to.throw()
    })
  })

  describe('buildPageNav', () => {
    it('returns PGN object for next (direction=0)', () => {
      const pgn = buildPageNav('next')
      expect(pgn.pgn).to.equal(61184)
      expect(pgn['Command']).to.equal(0x49)
      expect(pgn['Direction']).to.equal(0)
    })

    it('returns PGN object for previous (direction=1)', () => {
      const pgn = buildPageNav('previous')
      expect(pgn['Direction']).to.equal(1)
    })
  })
})

describe('PGN 126720 property command builders', () => {
  describe('buildSleepWake', () => {
    it('returns PGN 126720 with property command marker', () => {
      const pgn = buildSleepWake(true)
      expect(pgn.pgn).to.equal(126720)
      expect(pgn['Command']).to.equal(0xe5)
      expect(pgn['Manufacturer Code']).to.equal(229)
    })

    it('payload contains gnx_sleep_mode_id property name', () => {
      const pgn = buildSleepWake(true)
      const payload = pgn['Payload']
      expect(payload).to.be.instanceOf(Buffer)
      // PROPERTY_HEADER minus command byte = 13 bytes, then strLen byte, then property name
      const prop = 'gnx_sleep_mode_id'
      const str = payload.toString('ascii', 14, 14 + prop.length)
      expect(str).to.equal(prop)
    })

    it('sleep has value 0', () => {
      const pgn = buildSleepWake(true)
      const payload = pgn['Payload']
      const prop = 'gnx_sleep_mode_id'
      // header(13) + strLen(1) + string(17) + null(1) + separator(3) + value
      const valueOffset = 13 + 1 + prop.length + 1 + 3
      expect(payload[valueOffset]).to.equal(0x00)
    })

    it('wake has value 1', () => {
      const pgn = buildSleepWake(false)
      const payload = pgn['Payload']
      const prop = 'gnx_sleep_mode_id'
      const valueOffset = 13 + 1 + prop.length + 1 + 3
      expect(payload[valueOffset]).to.equal(0x01)
    })
  })

  describe('buildDisplaySelect', () => {
    it('payload contains gnx_selected_disp property name', () => {
      const pgn = buildDisplaySelect(2)
      const payload = pgn['Payload']
      const prop = 'gnx_selected_disp'
      const str = payload.toString('ascii', 14, 14 + prop.length)
      expect(str).to.equal(prop)
    })

    it('sets correct display index value', () => {
      const pgn = buildDisplaySelect(2)
      const payload = pgn['Payload']
      const prop = 'gnx_selected_disp'
      const valueOffset = 13 + 1 + prop.length + 1 + 3
      expect(payload[valueOffset]).to.equal(0x02)
    })

    it('throws for non-integer index', () => {
      expect(() => buildDisplaySelect(1.5)).to.throw()
    })

    it('throws for negative index', () => {
      expect(() => buildDisplaySelect(-1)).to.throw()
    })

    it('throws for NaN', () => {
      expect(() => buildDisplaySelect(NaN)).to.throw()
    })

    it('throws for index above 255', () => {
      expect(() => buildDisplaySelect(256)).to.throw()
    })

    it('throws for Infinity', () => {
      expect(() => buildDisplaySelect(Infinity)).to.throw()
    })
  })

  describe('per-property counters', () => {
    beforeEach(() => {
      resetCounters()
    })

    it('different properties get independent counters', () => {
      const sleep1 = buildSleepWake(true)
      const disp1 = buildDisplaySelect(0)
      const sleep2 = buildSleepWake(false)

      // Trailing bytes are last 7 bytes of each payload
      const sleepPayload1 = sleep1['Payload']
      const dispPayload = disp1['Payload']
      const sleepPayload2 = sleep2['Payload']

      // Counters start at 0 after reset (prev=-1, seq=(prev+1)&0x3FF=0)
      // Sleep seq=0 → T5=0x8e + (0 & 7)*0x10 = 0x8e, seq=1 → 0x9e
      const sleepT5_1 = sleepPayload1[sleepPayload1.length - 2]
      const sleepT5_2 = sleepPayload2[sleepPayload2.length - 2]
      expect(sleepT5_1).to.equal(0x8e) // seq=0
      expect(sleepT5_2).to.equal(0x9e) // seq=1

      // Display counter: seq=0 → T5=0x8e (independent from sleep)
      const dispT5 = dispPayload[dispPayload.length - 2]
      expect(dispT5).to.equal(0x8e) // seq=0
    })
  })
})

describe('decodeCounter', () => {
  it('decodes valid counters', () => {
    expect(decodeCounter(0x8e, 0)).to.equal(0)
    expect(decodeCounter(0xfe, 0x7f)).to.equal(1023)
  })
  it('returns null for invalid bytes', () => {
    expect(decodeCounter(0x00, 0)).to.equal(null)
    expect(decodeCounter(0x8f, 0)).to.equal(null)
    expect(decodeCounter(0x8e, 0x80)).to.equal(null)
  })
  it('decodes 3-byte counters above 1023', () => {
    expect(decodeCounter(0x8e, 0x80, 0x01)).to.equal(1024)
    // gnx_selected_disp NACK captured from live displays: ... 2f 07 e4 b1 f9 a9 fe 81 01
    expect(decodeCounter(0xfe, 0x81, 0x01)).to.equal(1039)
    expect(decodeCounter(0xfe, 0x81, 0x81)).to.equal(null)
  })
})

describe('extended (0x2f) trailer for counters above 1023', () => {
  beforeEach(() => resetCounters())

  it('keeps the 7-byte 0x2e trailer up to counter 1023', () => {
    ensureCounterAbove('gnx_selected_disp', 1022)
    const p = buildDisplaySelect(1)['Payload']
    expect(p[p.length - 7]).to.equal(0x2e)
    expect([p[p.length - 2], p[p.length - 1]]).to.deep.equal([0xfe, 0x7f])
  })

  it('switches to the 9-byte 2f 07 trailer with a 3-byte counter from 1024', () => {
    ensureCounterAbove('gnx_selected_disp', 1039)
    const p = buildDisplaySelect(1)['Payload']
    const t = p.slice(-9)
    expect(t[0]).to.equal(0x2f)
    expect(t[1]).to.equal(0x07)
    expect(t[2] & 0x80).to.equal(0x80)
    expect([...t.slice(6)]).to.deep.equal([0x8e, 0x82, 0x01]) // 1040
    expect(p[p.length - 10]).to.equal(1) // value byte right before the trailer
  })

  it('parses the extended trailer of a live display NACK', () => {
    const payload = Buffer.concat([
      Buffer.from('080a0a0501030d80d99efc081f12', 'hex'),
      Buffer.from('gnx_selected_disp\0', 'ascii'),
      Buffer.from('230901022f07e4b1f9a9fe8101', 'hex')
    ])
    const prop = parsePropertyPayload(payload)
    expect(prop.name).to.equal('gnx_selected_disp')
    expect(prop.value).to.equal(2)
    expect(prop.fingerprint).to.deep.equal([0xf9, 0xa9])
    expect(prop.seq).to.equal(1039)
  })

  it('round-trips its own extended trailer through the parser', () => {
    ensureCounterAbove('gnx_selected_disp', 5000)
    const prop = parsePropertyPayload(buildDisplaySelect(2)['Payload'])
    expect(prop.value).to.equal(2)
    expect(prop.seq).to.equal(5001)
  })
})

describe('custom PGN definitions with canboatjs', () => {
  const { FromPgn, addCustomPgns } = require('@canboat/canboatjs')
  addCustomPgns(require('../dist/pgns'))
  const parser = new FromPgn()

  it('decodes the full payload of a property command shorter than the declared field', () => {
    // gnx_selected_disp NACK captured from the live displays (48 bytes, 2f 07 trailer)
    const line = '2026-12-24T00:00:00.000Z,7,126720,8,255,48,e5,98,e5,08,0a,0a,05,01,03,0d,80,d9,9e,fc,08,1f,12,' +
      '67,6e,78,5f,73,65,6c,65,63,74,65,64,5f,64,69,73,70,00,23,09,01,02,2f,07,e4,b1,f9,a9,fe,81,01'
    const fields = parser.parseString(line).fields
    const payload = Buffer.from(fields.payload.split(' ').map(h => parseInt(h, 16)))
    expect(parsePropertyPayload(payload)).to.include({ name: 'gnx_selected_disp', value: 2, seq: 1039 })
  })
})
