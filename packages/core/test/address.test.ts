import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanAddress, cleanReference, tokenNames } from '../src/address.ts'
import { PackmeinError } from '../src/index.ts'
import { TOKEN_PARAMETERS } from '../src/rules.ts'

function cleaned(address: string, extra?: readonly string[]): string | undefined {
  return cleanAddress(address, tokenNames(extra))?.address
}

function removedFrom(address: string, extra?: readonly string[]): string[] | undefined {
  return cleanAddress(address, tokenNames(extra))?.removed
}

test('the built-in list is the approved one: 27 names, none of them code, key or state', () => {
  assert.equal(TOKEN_PARAMETERS.length, 27)
  assert.equal(new Set(TOKEN_PARAMETERS).size, 27)
  for (const name of ['code', 'key', 'state']) assert.ok(!TOKEN_PARAMETERS.includes(name))
})

for (const name of TOKEN_PARAMETERS) {
  test(`the query parameter ${name} is removed and its neighbours stay`, () => {
    assert.equal(cleaned(`https://example.com/?a=1&${name}=x&b=2`), 'https://example.com/?a=1&b=2')
    assert.deepEqual(removedFrom(`https://example.com/?${name}=x`), [name])
  })

  test(`the near misses of ${name} stay`, () => {
    for (const near of [`only_${name}`, `${name}s`, `${name}_x`]) {
      const address = `https://example.com/?${near}=1`
      assert.equal(cleaned(address), address)
    }
  })
}

test('credentials of an http or https address are removed', () => {
  assert.equal(cleaned('https://user:pw@example.com/a'), 'https://example.com/a')
  assert.equal(cleaned('http://user@example.com:8080/a?x=1'), 'http://example.com:8080/a?x=1')
  assert.equal(cleaned('HTTPS://user:pw@example.com/'), 'HTTPS://example.com/')
  assert.deepEqual(removedFrom('https://user:pw@example.com/a'), ['userinfo'])
})

test('an @ in the path or query is not userinfo', () => {
  for (const address of [
    'https://example.com/@name',
    'https://example.com/?mail=a@b',
    'https://example.com/#a@b',
  ]) {
    assert.equal(cleaned(address), address)
  }
})

test('the last @ of the authority ends the userinfo, as in a browser', () => {
  assert.equal(cleaned('https://a@b@example.com/'), 'https://example.com/')
})

test('a backslash ends the authority like a slash, as in a browser', () => {
  assert.equal(cleaned('https://user:pw@example.com\\a'), 'https://example.com\\a')
  assert.equal(cleaned('https://example.com\\@evil/'), 'https://example.com\\@evil/')
})

test('slashes before the host are kept as written', () => {
  assert.equal(
    cleaned('https:/user:pw@example.com/'),
    'https:/user:pw@example.com/'.replace('user:pw@', ''),
  )
  assert.equal(cleaned('https:///user:pw@example.com/'), 'https:///example.com/')
})

test('tabs, line breaks and leading blanks are ignored like a browser does', () => {
  assert.equal(
    cleaned('  htt\tps://us\ner:pw@example.com/?acc\ness_token=x'),
    'https://example.com/',
  )
})

test('an IPv6 host keeps its brackets', () => {
  assert.equal(cleaned('http://user:pw@[::1]:8080/a'), 'http://[::1]:8080/a')
})

test('a name is compared case-insensitively and after percent-decoding', () => {
  assert.equal(cleaned('https://example.com/?ACCESS_TOKEN=x'), 'https://example.com/')
  assert.equal(cleaned('https://example.com/?%61ccess_token=x'), 'https://example.com/')
  assert.equal(cleaned('https://example.com/?X-Amz-Signature=x&a=1'), 'https://example.com/?a=1')
})

test('the loss names the listed name, not what the address spelled', () => {
  assert.deepEqual(removedFrom('https://example.com/?%41CCESS_token=secretvalue'), ['access_token'])
})

test('a name that is not valid percent-encoding is compared as written', () => {
  assert.equal(
    cleaned('https://example.com/?%E0%A4%A=1&token=x'),
    'https://example.com/?%E0%A4%A=1',
  )
})

test('a repeated parameter is removed every time', () => {
  assert.equal(cleaned('https://example.com/?token=a&x=1&token=b'), 'https://example.com/?x=1')
  assert.deepEqual(removedFrom('https://example.com/?token=a&token=b'), ['token', 'token'])
})

test('a parameter with no value carries no secret and stays', () => {
  assert.equal(cleaned('https://example.com/?token'), 'https://example.com/?token')
})

test('an empty value is removed', () => {
  assert.equal(cleaned('https://example.com/?token=&a=1'), 'https://example.com/?a=1')
})

test('a semicolon separates parameters too', () => {
  assert.equal(cleaned('https://example.com/?a=1;token=x;b=2'), 'https://example.com/?a=1;b=2')
})

test('code, key and state stay unless the caller lists them', () => {
  const address = 'https://example.com/?code=1&state=2&key=3'
  assert.equal(cleaned(address), address)
  assert.equal(cleaned(address, ['code', 'KEY']), 'https://example.com/?state=2')
  assert.deepEqual(removedFrom(address, ['code', 'KEY']), ['code', 'key'])
})

test('a caller name is matched like a built-in one', () => {
  assert.equal(cleaned('https://example.com/?%43ODE=1', ['code']), 'https://example.com/')
})

test('a link whose only query is a token has no trailing question mark', () => {
  assert.equal(cleaned('https://example.com/a?token=x'), 'https://example.com/a')
  assert.equal(cleaned('https://example.com/a?token=x#top'), 'https://example.com/a#top')
})

test('a fragment that is a parameter list with a listed name is removed whole', () => {
  assert.equal(cleaned('https://example.com/#access_token=x&state=y'), 'https://example.com/')
  assert.equal(cleaned('https://example.com/p?a=1#state=y&id_token=z'), 'https://example.com/p?a=1')
  assert.deepEqual(removedFrom('https://example.com/#access_token=x&state=y'), ['access_token'])
})

test('a fragment without a listed name stays', () => {
  for (const fragment of ['#section-2', '#state=y', '#', '#a=1&b=2', '#/route?x=1']) {
    const address = `https://example.com/${fragment}`
    assert.equal(cleaned(address), address)
  }
})

test('a path parameter with a listed name is removed', () => {
  assert.equal(cleaned('https://example.com/a;jsessionid=ABC?x=1'), 'https://example.com/a?x=1')
  assert.equal(cleaned('https://example.com/a;jsessionid=ABC/b;v=2'), 'https://example.com/a/b;v=2')
  assert.equal(cleaned('https://example.com/a;v=1;sid=9'), 'https://example.com/a;v=1')
})

test('credentials, path, query and fragment are all cleaned in one address', () => {
  assert.equal(
    cleaned('https://u:p@example.com/a;jsessionid=1?token=x&k=v#access_token=y'),
    'https://example.com/a?k=v',
  )
  assert.deepEqual(
    removedFrom('https://u:p@example.com/a;jsessionid=1?token=x&k=v#access_token=y'),
    ['userinfo', 'jsessionid', 'token', 'access_token'],
  )
})

test('other schemes are left alone', () => {
  for (const address of [
    'mailto:a@example.com?subject=Hi',
    'mailto:a@example.com?token=x',
    'tel:+123',
    'data:image/png;base64,AAAA?token=x',
  ]) {
    assert.equal(cleaned(address), address)
  }
})

test('text with no scheme is not an address', () => {
  for (const text of [
    'not an address',
    '',
    '/a?token=x',
    '#frag',
    '?token=x',
    '//user:pw@host/',
    '1x:y',
  ]) {
    assert.equal(cleanAddress(text), undefined)
  }
})

test('an address with nothing to remove comes back as it came', () => {
  const address = '  https://example.com/a?x=1#y '
  assert.equal(cleaned(address), address)
  assert.deepEqual(removedFrom(address), [])
})

test('a very long address is cleaned', () => {
  const long = `https://example.com/?${'a=1&'.repeat(50_000)}token=x`
  assert.equal(cleaned(long)?.includes('token'), false)
})

test('extra names: a non-list, a non-string, an empty string and 1,000 names are refused by option name', () => {
  const bad: unknown[] = [
    'code',
    [1],
    [''],
    Array.from({ length: 1000 }, (_, index) => `n${index}`),
    [{}],
    ['x'.repeat(41)],
  ]
  for (const names of bad) {
    assert.throws(
      () => tokenNames(names),
      (error: unknown) =>
        error instanceof PackmeinError &&
        error.code === 'INVALID_INPUT' &&
        error.message.includes('tokenParameters'),
    )
  }
})

test('extra names: a getter that throws and a Proxy are refused, not leaked', () => {
  const list = ['a']
  const hostile = new Proxy(list, {
    get(target, property) {
      if (property === 'length') throw new Error('boom secret')
      return Reflect.get(target, property)
    },
  })
  assert.throws(
    () => tokenNames(hostile),
    (error: unknown) =>
      error instanceof PackmeinError &&
      error.message.includes('tokenParameters') &&
      !error.message.includes('secret'),
  )
  const sparse = new Array(3) as unknown[]
  assert.throws(() => tokenNames(sparse), PackmeinError)
})

test('extra names: none given means the built-in list', () => {
  assert.equal(tokenNames(undefined).size, TOKEN_PARAMETERS.length)
  assert.equal(tokenNames([]).size, TOKEN_PARAMETERS.length)
})

test('ws, wss and ftp addresses lose their credentials and tokens too', () => {
  assert.equal(cleaned('wss://u:pw@h.test/s?token=x'), 'wss://h.test/s')
  assert.equal(cleaned('ftp://user:pw@example.com/'), 'ftp://example.com/')
})

test('a fragment that holds a route with a listed parameter is removed', () => {
  for (const fragment of [
    '#/callback?access_token=x&a=1',
    '#?access_token=x',
    '#!/cb?token=x',
    '#/cb#access_token=x',
  ]) {
    assert.equal(cleaned(`https://host.test/${fragment}`), 'https://host.test/', fragment)
  }
})

test('PHP and Rails spellings of a listed name match', () => {
  for (const spelling of [
    'access.token',
    'access%20token',
    'token[]',
    'auth[token]',
    'ACCESS.TOKEN',
  ]) {
    const found = removedFrom(`https://h.test/?${spelling}=x&a=1`)
    assert.equal(found?.length, 1, spelling)
  }
})

test('a doubled or trailing separator left by a removal is trimmed', () => {
  assert.equal(cleaned('https://h.test/?b=1&token=x&'), 'https://h.test/?b=1')
})

test('a backslash ends a path segment, so its parameters are cleaned in place', () => {
  assert.equal(cleaned('https://h.test/a;jsessionid=X\\b?y=1'), 'https://h.test/a\\b?y=1')
})

test('a reference with no scheme is cleaned like an address', () => {
  assert.equal(cleanReference('/i.png?token=x&a=1').address, '/i.png?a=1')
  assert.equal(cleanReference('//user:pw@h.test/i.png?token=x').address, '//h.test/i.png')
  assert.equal(cleanReference('#access_token=x').address, '')
  assert.equal(cleanReference('#section').address, '#section')
  assert.equal(cleanReference('a/b;jsessionid=1').address, 'a/b')
  assert.equal(cleanReference('mailto:a@b.test?token=x').address, 'mailto:a@b.test?token=x')
  assert.deepEqual(cleanReference('/plain?x=1').removed, [])
})
