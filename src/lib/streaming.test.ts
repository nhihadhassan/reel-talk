import { describe, expect, it } from 'vitest';

import { canStream, groupServices, passesStreamingFilter, serviceKey, streamingLabel } from './streaming';

const on = (...names: string[]) => ({ stream: names.map((name) => ({ name })), free: [] });
const free = (...names: string[]) => ({ stream: [], free: names.map((name) => ({ name })) });

describe('serviceKey', () => {
  it.each([
    ['Netflix Standard with Ads', 'Netflix'],
    ['Amazon Prime Video with Ads', 'Amazon Prime Video'],
    ['Crave Amazon Channel', 'Crave'],
    ['Paramount+ Amazon Channel', 'Paramount Plus'],
    ['Paramount Plus Apple TV Channel ', 'Paramount Plus'],
    ['Paramount Plus Essential', 'Paramount Plus'],
    ['Paramount+ Roku Premium Channel', 'Paramount Plus'],
    ['Apple TV+', 'Apple TV'],
    ['Max', 'HBO Max'],
  ])('%s is %s', (listed, service) => {
    expect(serviceKey(listed)).toBe(serviceKey(service));
  });

  it('keeps different services apart', () => {
    const names = ['Netflix', 'Disney Plus', 'Amazon Prime Video', 'Amazon Video', 'Apple TV', 'Apple TV Store', 'Канал', '日本映画'];
    expect(new Set(names.map(serviceKey)).size).toBe(names.length);
  });
});

it('lists each service once, by its plainest name, most popular first, without shops', () => {
  const option = (name: string, displayPriority: number) => ({ name, displayPriority, logoPath: `/${displayPriority}.jpg` });
  expect(
    groupServices([
      option('Crave', 5),
      option('Netflix Standard with Ads', 1),
      option('Netflix', 2),
      option('Crave Amazon Channel', 9),
      option('Apple TV Store', 3),
    ]),
  ).toEqual([
    { key: 'netflix', name: 'Netflix', logoPath: '/2.jpg' },
    { key: 'crave', name: 'Crave', logoPath: '/5.jpg' },
  ]);
});

describe('canStream', () => {
  it('matches a plan or channel of a service the member has', () => {
    expect(canStream(on('Netflix Standard with Ads'), ['netflix'])).toBe(true);
    expect(canStream(on('Crave'), ['netflix'])).toBe(false);
  });

  it('counts free services for everyone, except those needing a library card', () => {
    expect(canStream(free('Tubi TV'), ['netflix'])).toBe(true);
    expect(canStream(free('Kanopy'), ['netflix'])).toBe(false);
    expect(canStream(free('Kanopy'), ['kanopy'])).toBe(true);
  });

  it('is false when nothing streams the film', () => {
    expect(canStream(null, ['netflix'])).toBe(false);
    expect(canStream(on(), ['netflix'])).toBe(false);
  });
});

describe('the club filter', () => {
  const streaming = { members: 4, sharing: 3, films: { all: 3, some: 1, none: 0 } };

  it('means everyone who has added their services', () => {
    const passing = (mode: 'any' | 'someone' | 'everyone') =>
      ['all', 'some', 'none', 'unchecked'].filter((id) => passesStreamingFilter(streaming, id, mode));
    expect(passing('any')).toEqual(['all', 'some', 'none', 'unchecked']);
    expect(passing('someone')).toEqual(['all', 'some']);
    expect(passing('everyone')).toEqual(['all']);
  });

  it('never says everyone while someone has not answered, or anything about an unchecked film', () => {
    expect(streamingLabel(streaming, 'all')).toBe('3 of 4 can stream it');
    expect(streamingLabel({ ...streaming, members: 3 }, 'all')).toBe('Everyone can stream it');
    expect(streamingLabel(streaming, 'none')).toBe('Not on your services');
    expect(streamingLabel(streaming, 'unchecked')).toBeNull();
    expect(streamingLabel({ members: 4, sharing: 0, films: {} }, 'all')).toBeNull();
  });
});
