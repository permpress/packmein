import assert from 'node:assert/strict'
import { isIP } from 'node:net'
import { test } from 'node:test'
import {
  classifyAddress,
  isMetadataAddress,
  isPublicAddress,
  policyAllows,
} from '../src/egress/addresses.ts'

// [range, an address inside it, the address just below, the address just above].
// A neighbour is `undefined` where it falls in another refused range or outside the space.
type RangeRow = [string, string, string | undefined, string | undefined]

const IPV4_ROWS: RangeRow[] = [
  ['0.0.0.0/8', '0.0.0.0', undefined, '1.0.0.0'],
  ['10.0.0.0/8', '10.1.2.3', '9.255.255.255', '11.0.0.0'],
  ['100.64.0.0/10', '100.64.0.1', '100.63.255.255', '100.128.0.0'],
  ['127.0.0.0/8', '127.0.0.1', '126.255.255.255', '128.0.0.0'],
  ['169.254.0.0/16', '169.254.1.1', '169.253.255.255', '169.255.0.0'],
  ['172.16.0.0/12', '172.31.255.255', '172.15.255.255', '172.32.0.0'],
  ['192.0.0.0/24', '192.0.0.8', '191.255.255.255', '192.0.1.0'],
  ['192.0.2.0/24', '192.0.2.7', '192.0.1.255', '192.0.3.0'],
  ['192.88.99.0/24', '192.88.99.1', '192.88.98.255', '192.88.100.0'],
  ['192.168.0.0/16', '192.168.0.1', '192.167.255.255', '192.169.0.0'],
  ['198.18.0.0/15', '198.19.255.255', '198.17.255.255', '198.20.0.0'],
  ['198.51.100.0/24', '198.51.100.9', '198.51.99.255', '198.51.101.0'],
  ['203.0.113.0/24', '203.0.113.9', '203.0.112.255', '203.0.114.0'],
  ['224.0.0.0/4', '224.0.0.1', '223.255.255.255', undefined],
  ['240.0.0.0/4', '255.255.255.255', undefined, undefined],
]

const IPV6_ROWS: RangeRow[] = [
  ['fc00::/7', 'fd12:3456::1', undefined, undefined],
  ['fe80::/10', 'fe80::1', undefined, undefined],
  ['fec0::/10', 'fec0::1', undefined, undefined],
  ['ff00::/8', 'ff02::1', undefined, undefined],
  ['100::/64', '100::1', undefined, undefined],
  ['2001::/23', '2001::1', '2000:ffff:ffff::1', '2001:200::1'],
  ['2001:db8::/32', '2001:db8::1', '2001:db7:ffff::1', '2001:db9::1'],
  ['3fff::/20', '3fff:fff::1', '3ffe:ffff::1', '3fff:1000::1'],
  ['64:ff9b:1::/48', '64:ff9b:1::8.8.8.8', undefined, undefined],
]

for (const [range, inside, below, above] of [...IPV4_ROWS, ...IPV6_ROWS]) {
  test(`${range}: refused inside, and public on each side where the neighbour is public`, () => {
    assert.equal(isPublicAddress(inside), false, `${inside} is inside ${range}`)
    if (below) assert.equal(isPublicAddress(below), true, `${below} is below ${range}`)
    if (above) assert.equal(isPublicAddress(above), true, `${above} is above ${range}`)
  })
}

test('IPv4 ranges reach the edges, not just the middle', () => {
  const edges = ['172.16.0.0', '172.31.255.255', '100.127.255.255', '198.19.0.0', '127.255.255.255']
  for (const address of edges) assert.notEqual(classifyAddress(address), 'public', address)
})

test('ordinary public addresses pass', () => {
  for (const address of [
    '8.8.8.8',
    '1.1.1.1',
    '93.184.216.34',
    '2606:4700::1111',
    '2001:4860:4860::8888',
  ]) {
    assert.equal(isPublicAddress(address), true, address)
  }
})

test('::, ::1 and every address outside 2000::/3 are refused', () => {
  for (const address of ['::', '::1', '::2:0:0', '4000::1', '8000::1', 'fbff::1', '5f00::1']) {
    assert.equal(isPublicAddress(address), false, address)
  }
})

test('IPv4-compatible, translated and ISATAP forms are refused whatever they hold', () => {
  const refused = [
    '::8.8.8.8',
    '::808:808',
    '::7f00:1',
    '::ffff:0:808:808',
    '::ffff:0:7f00:1',
    '2600::5efe:808:808',
    '2002:808:808::5efe:a9fe:a9fe',
    '2002:102:304::200:5efe:7f00:1',
    '2600::200:5efe:808:808',
    '2a00:1450::5efe:7f00:1',
  ]
  for (const address of refused) assert.notEqual(classifyAddress(address), 'public', address)
  assert.equal(classifyAddress('::'), 'local')
  assert.equal(classifyAddress('::1'), 'local')
  assert.equal(classifyAddress('::2'), 'reserved')
  assert.equal(classifyAddress('2600::5efe:1'), 'public', 'only the ISATAP marker is refused')
})

test('addresses that carry an IPv4 address are judged by it', () => {
  const refused = [
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::FFFF:7F00:1',
    '::127.0.0.1',
    '64:ff9b::7f00:1',
    '64:ff9b::10.0.0.1',
    '2002:7f00:1::',
    '2002:a00:1::1',
    '::ffff:192.168.1.1',
    '0:0:0:0:0:ffff:7f00:1',
  ]
  for (const address of refused) assert.equal(isPublicAddress(address), false, address)
  const allowed = ['::ffff:8.8.8.8', '::ffff:808:808', '64:ff9b::808:808', '2002:808:808::']
  for (const address of allowed) assert.equal(isPublicAddress(address), true, address)
})

test('the forms Chrome sends for loopback are refused as Chrome sends them', () => {
  // Chrome rewrites 127.1, 2130706433, 0x7f000001 and octal forms to 127.0.0.1 before it connects.
  for (const address of ['127.0.0.1', '::1', '::ffff:7f00:1', '0.0.0.0']) {
    assert.notEqual(classifyAddress(address), 'public', address)
  }
})

test('text that is not a plain address is unparseable, never public', () => {
  const bad = [
    '',
    ' ',
    '127.1',
    '2130706433',
    '0x7f000001',
    '017700000001',
    '010.0.0.1',
    '8.8.8.08',
    '8.8.8.8 ',
    ' 8.8.8.8',
    '8.8.8.8\n',
    '8.8.8',
    '8.8.8.8.8',
    '256.1.1.1',
    '1.1.1.-1',
    '8.8.8.8/32',
    '::ffff:8.8.8.8%en0',
    'fe80::1%eth0',
    '[::1]',
    '1::2::3',
    ':::',
    '::g',
    '1:2:3:4:5:6:7:8:9',
    '1:2:3:4:5:6:7:8::',
    '12345::',
    '1.2.3.4::',
    '::1.2.3',
    '::1.2.3.4.5',
    'example.com',
    ':1::',
    '١.1.1.1',
  ]
  for (const address of bad)
    assert.equal(classifyAddress(address), 'unparseable', JSON.stringify(address))
})

test('a value that is not a string is unparseable', () => {
  for (const value of [
    undefined,
    null,
    0,
    2130706433,
    true,
    [],
    {},
    ['8.8.8.8'],
    { toString: () => '8.8.8.8' },
  ]) {
    assert.equal(classifyAddress(value), 'unparseable')
  }
})

test('the parser agrees with node:net on which text is an address', () => {
  const samples = [
    '1.2.3.4',
    '01.2.3.4',
    '1.2.3',
    '::',
    '::1',
    '1::',
    '1::2',
    '1:2:3:4:5:6:7::',
    '::2:3:4:5:6:7:8',
    '1:2:3:4:5:6:7:8',
    '1:2:3:4:5:6:1.2.3.4',
    '::1.2.3.4',
    '1::1.2.3.4',
    '1:2:3:4:5:6:7:1.2.3.4',
    ':1:2:3:4:5:6:7',
    '1:2:3:4:5:6:7:',
    'abcd:ef01::',
    'ABCD:EF01::1',
    '::ffff:1.2.3.4',
    '1:::2',
    '1::2::',
    '0:0:0:0:0:0:0:0::',
  ]
  for (const sample of samples) {
    assert.equal(classifyAddress(sample) !== 'unparseable', isIP(sample) !== 0, sample)
  }
})

test('metadata addresses are their own class, also in wrapped forms', () => {
  const metadata = [
    '169.254.169.254',
    'fd00:ec2::254',
    'FD00:EC2:0:0:0:0:0:254',
    '168.63.129.16',
    '100.100.100.200',
    '169.254.170.2',
    '169.254.170.23',
    '169.254.0.23',
    'fd00:ec2::23',
    'fd20:ce::254',
    'fd00:c1::a9fe:a9fe',
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe',
    '64:ff9b::a9fe:a9fe',
    '2002:a9fe:a9fe::',
    '::ffff:168.63.129.16',
  ]
  for (const address of metadata) {
    assert.equal(isMetadataAddress(address), true, address)
    assert.equal(classifyAddress(address), 'metadata', address)
  }
  for (const address of [
    '169.253.255.255',
    '169.255.0.0',
    '168.63.129.17',
    'fd00:ec3::1',
    'fd00:c2::1',
    '8.8.8.8',
    '10.0.0.1',
  ]) {
    assert.equal(isMetadataAddress(address), false, address)
  }
})

test('every address of a metadata range is metadata, also in wrapped forms', () => {
  const inside = [
    '169.254.0.0',
    '169.254.0.1',
    '169.254.1.1',
    '169.254.7.7',
    '169.254.255.254',
    '169.254.255.255',
    'fd00:ec2::',
    'fd00:ec2::1',
    'fd00:ec2:ffff:ffff:ffff:ffff:ffff:ffff',
    'fd20:ce::1',
    'fd20:ce:ffff::1',
    'fd00:c1::1',
    'fd00:c1:ffff::1',
    'fd20:ce::',
    'fd20:ce:ffff:ffff:ffff:ffff:ffff:ffff',
    'fd00:c1::',
    'fd00:c1:ffff:ffff:ffff:ffff:ffff:ffff',
    'FD20:CE::1',
    'fd00:ec2:0:0:0:0:0:0',
    '::ffff:100.100.100.200',
    '2002:a83f:8110::',
    '64:ff9b::6464:64c8',
    '::ffff:169.254.1.1',
    '::ffff:a9fe:0101',
    '64:ff9b::169.254.1.1',
    '64:ff9b::a9fe:0101',
    '2002:a9fe:0101::',
    '2002:a9fe:ffff::',
  ]
  for (const address of inside) assert.equal(classifyAddress(address), 'metadata', address)
})

test('shortened, decimal, hex and octal spellings of a metadata address are unparseable', () => {
  for (const address of [
    '169.254.1',
    '2852039166',
    '0xa9fea9fe',
    '0251.0376.0251.0376',
    '169.254.01.1',
  ]) {
    assert.equal(classifyAddress(address), 'unparseable', address)
  }
})

test('the neighbours of a metadata range keep their class', () => {
  const neighbours: [string, string][] = [
    ['169.253.255.255', 'public'],
    ['169.255.0.0', 'public'],
    ['::ffff:169.255.0.0', 'public'],
    ['2002:a9ff::', 'public'],
    ['168.63.129.15', 'public'],
    ['168.63.129.17', 'public'],
    ['100.100.100.199', 'local'],
    ['100.100.100.201', 'local'],
    ['fd00:ec3::1', 'local'],
    ['fd00:ec1:ffff::1', 'local'],
    ['fd00:c2::1', 'local'],
    ['fd00:c0:ffff::1', 'local'],
    ['fd20:cf::1', 'local'],
    ['fd20:cd:ffff::1', 'local'],
    ['fd00::1', 'local'],
    ['fd21:ce::1', 'local'],
  ]
  for (const [address, expected] of neighbours) {
    assert.equal(classifyAddress(address), expected, address)
  }
})

test('allowPrivateNetwork admits local ranges and never metadata, reserved or unparseable ones', () => {
  const strict = { allowPrivateNetwork: false }
  const open = { allowPrivateNetwork: true }
  const verdicts: [string, boolean, boolean][] = [
    // address, allowed by default, allowed with allowPrivateNetwork
    ['8.8.8.8', true, true],
    ['127.0.0.1', false, true],
    ['::1', false, true],
    ['10.1.2.3', false, true],
    ['100.64.0.1', false, true],
    ['169.254.1.1', false, false],
    ['169.254.255.254', false, false],
    ['fd00:ec2::1', false, false],
    ['fd20:ce::1', false, false],
    ['fd00:c1::1', false, false],
    ['::ffff:169.254.1.1', false, false],
    ['64:ff9b::169.254.1.1', false, false],
    ['2002:a9fe:0101::', false, false],
    ['169.253.255.255', true, true],
    ['fd00:ec3::1', false, true],
    ['fd12::1', false, true],
    ['fe80::1', false, true],
    ['::ffff:192.168.0.1', false, true],
    ['169.254.169.254', false, false],
    ['fd00:ec2::254', false, false],
    ['168.63.129.16', false, false],
    ['::ffff:169.254.169.254', false, false],
    ['224.0.0.1', false, false],
    ['255.255.255.255', false, false],
    ['2001:db8::1', false, false],
    ['192.0.2.1', false, false],
    ['127.1', false, false],
  ]
  for (const [address, byDefault, withOption] of verdicts) {
    assert.equal(policyAllows(strict, classifyAddress(address)), byDefault, `${address} by default`)
    assert.equal(
      policyAllows(open, classifyAddress(address)),
      withOption,
      `${address} with the option`,
    )
  }
})

test('IPv6 local ranges stop at their edges', () => {
  const edges: [string, string][] = [
    ['fbff:ffff::1', 'reserved'],
    ['fc00::1', 'local'],
    ['fdff:ffff::1', 'local'],
    ['fe00::1', 'reserved'],
    ['fe7f::1', 'reserved'],
    ['fe80::1', 'local'],
    ['febf:ffff::1', 'local'],
    ['fec0::1', 'local'],
    ['feff::1', 'local'],
    ['ff00::1', 'reserved'],
  ]
  for (const [address, expected] of edges) assert.equal(classifyAddress(address), expected, address)
})
