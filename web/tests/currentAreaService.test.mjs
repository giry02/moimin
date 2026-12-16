import assert from 'node:assert/strict';
import test from 'node:test';
import { acquireCurrentArea, currentAreaFromResponse, CURRENT_AREA_CONSENT_VERSION, CURRENT_AREA_ENDPOINT } from '../src/currentAreaService.ts';

const response = {
  countryCode: 'KR', principalSubdivision: '부산광역시', principalSubdivisionCode: 'KR-26', city: '부산광역시', locality: '우동',
  localityInfo: { administrative: [{ name: '부산광역시', order: 2 }, { name: '해운대구', order: 3 }] },
};

test('current area accepts both coordinate response markers and returns only administrative labels', () => {
  const current = { ...response, latitude: 35.159, longitude: 129.16, lookupSource: 'coordinates' };
  const area = currentAreaFromResponse(current, 30);
  assert.deepEqual(area, {
    region: '부산', district: '해운대구', neighborhood: '우동', accuracyMeters: 30,
    source: 'DEVICE_REVERSE_GEOCODE', precision: 'NEIGHBORHOOD', needsReview: true, attribution: '주소 변환: BigDataCloud',
  });
  assert.deepEqual(currentAreaFromResponse({ ...current, lookupSource: 'reverseGeocoding' }, 30), area);
});

test('current area rejects IP responses and unverified lookup sources', () => {
  for (const lookupSource of ['ip geolocation', 'ipGeolocation', undefined]) {
    assert.throws(() => currentAreaFromResponse({ ...response, lookupSource }, 30), { code: 'INACCURATE' });
  }
});

test('current area activates GPS on the first consented lookup without using a cached position', async () => {
  let positionRequests = 0;
  let reverseGeocodingRequests = 0;
  const area = await acquireCurrentArea({
    consent: { accepted: true, purpose: 'GROUP_NEARBY', version: CURRENT_AREA_CONSENT_VERSION },
    secureContext: true,
    geolocation: {
      getCurrentPosition(success, failure, options) {
        positionRequests += 1;
        assert.equal(options.maximumAge, 0);
        if (!options.enableHighAccuracy) return failure({ code: 3 });
        success({ coords: { latitude: 35.159, longitude: 129.16, accuracy: 30 } });
      },
    },
    fetch: async () => {
      reverseGeocodingRequests += 1;
      return Response.json({ ...response, lookupSource: 'coordinates' });
    },
  });
  assert.equal(positionRequests, 1);
  assert.equal(reverseGeocodingRequests, 1);
  assert.equal(area.neighborhood, '우동');
});

test('current area sends only the consented device position and never retries an IP lookup', async () => {
  const requests = [];
  const options = {
    consent: { accepted: true, purpose: 'GROUP_NEARBY', version: CURRENT_AREA_CONSENT_VERSION },
    secureContext: true,
    geolocation: { getCurrentPosition: success => success({ coords: { latitude: 35.159, longitude: 129.16, accuracy: 30 } }) },
    fetch: async (input, init) => {
      const url = new URL(input);
      requests.push(url);
      assert.equal(url.origin + url.pathname, CURRENT_AREA_ENDPOINT);
      assert.deepEqual(Object.fromEntries(url.searchParams), { latitude: '35.159', longitude: '129.16', localityLanguage: 'ko' });
      assert.equal(init.credentials, 'omit');
      return Response.json({ ...response, lookupSource: 'ipGeolocation' });
    },
  };
  await assert.rejects(acquireCurrentArea(options), { code: 'INACCURATE' });
  assert.equal(requests.length, 1);
});
