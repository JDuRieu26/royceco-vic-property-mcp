/**
 * Smoke test — run this on a machine with real internet access.
 *
 *   node test/smoke.mjs
 *
 * It calls the live Victorian services directly (no deployment needed) and
 * asserts the results are structurally sane and, critically, that SPATIAL
 * FILTERS ARE ACTUALLY BEING APPLIED.
 *
 * That last test exists for a reason. During development, a different fetch
 * layer silently ignored the point geometry and returned the first feature in
 * the layer — a public park in Banyule, for an address in Pakenham. It looked
 * like a clean answer. Any tool that can do that is worse than no tool, so this
 * suite proves two distant points return different results before anything is
 * trusted.
 */

import {
  findAddress, planningControls, parcelDetails, siteScreen, parseAddress,
} from '../src/tools.js';

const VIC_BBOX = { minLon: 140.9, maxLon: 150.1, minLat: -39.2, maxLat: -33.9 };

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    failures.push({ name, detail });
    console.log(`  FAIL  ${name}${detail ? `\n        ${JSON.stringify(detail)}` : ''}`);
  }
}

function section(t) {
  console.log(`\n${'-'.repeat(72)}\n${t}\n${'-'.repeat(72)}`);
}

// --------------------------------------------------------------- 0. pure logic
section('0. Address parsing (no network)');
{
  const a = parseAddress('9/209 Toorak Road, South Yarra VIC 3141');
  check('unit extracted', a.unit === '9', a);
  check('house number extracted', a.houseNumber === 209, a);
  check('road extracted', a.road.startsWith('TOORAK'), a);
  check('locality extracted', a.locality === 'SOUTH YARRA', a);
  check('postcode extracted', a.postcode === '3141', a);

  const b = parseAddress('75 Main Street Pakenham');
  check('no-comma form still finds number', b.houseNumber === 75, b);

  const c = parseAddress('Unit 3 12-14 Station Street, Officer VIC 3809');
  check('range number handled', c.houseNumber === 12, c);
  check('unit word form handled', c.unit === '3', c);
}

// ------------------------------------------------------------ 1. address search
section('1. Address resolution');
let southYarra;
try {
  southYarra = await findAddress({ address: '209 Toorak Road, South Yarra' });
  check('returned at least one candidate', southYarra.match_count > 0, {
    count: southYarra.match_count, expr: southYarra.matched_expression,
  });
  const c = southYarra.candidates[0];
  if (c) {
    console.log(`        → ${c.ezi_address}  (${c.lat}, ${c.lon})`);
    check('coordinates inside Victoria',
      c.lon > VIC_BBOX.minLon && c.lon < VIC_BBOX.maxLon
      && c.lat > VIC_BBOX.minLat && c.lat < VIC_BBOX.maxLat, c);
    check('has a property_pfi', !!c.property_pfi, c);
  }
} catch (e) {
  check('address search did not throw', false, e.message);
}

// ------------------------------------------------- 2. THE SPATIAL FILTER TEST
section('2. Spatial filter integrity (the important one)');
try {
  // Two points a long way apart, in different municipalities.
  const a = await planningControls({ address: '209 Toorak Road, South Yarra' });
  const b = await planningControls({ address: '75 Main Street, Pakenham' });

  console.log(`        South Yarra → scheme=${a.planning_scheme} zone=${a.zones.map((z) => z.zone_code).join('/')}`);
  console.log(`        Pakenham    → scheme=${b.planning_scheme} zone=${b.zones.map((z) => z.zone_code).join('/')}`);

  check('point A returned a zone', a.zones.length > 0, a.zones);
  check('point B returned a zone', b.zones.length > 0, b.zones);
  check('the two points return DIFFERENT planning schemes — spatial filter is working',
    !!a.planning_scheme && !!b.planning_scheme && a.planning_scheme !== b.planning_scheme,
    { a: a.planning_scheme, b: b.planning_scheme });
  check('South Yarra resolves to Stonnington',
    String(a.planning_scheme || '').toUpperCase().includes('STONNINGTON'),
    a.planning_scheme);
  check('Pakenham resolves to Cardinia',
    String(b.planning_scheme || '').toUpperCase().includes('CARDINIA'),
    b.planning_scheme);
  check('zone codes look like planning codes',
    a.zones.every((z) => /^[A-Z0-9]{2,12}$/.test(String(z.zone_code || ''))),
    a.zones.map((z) => z.zone_code));
  check('South Yarra is inside the urban growth boundary',
    a.inside_urban_growth_boundary === true, a.inside_urban_growth_boundary);
} catch (e) {
  check('spatial filter test did not throw', false, e.message);
}

// ------------------------------------------------------------------ 3. parcels
section('3. Parcel details and land area');
try {
  const p = await parcelDetails({ address: '209 Toorak Road, South Yarra' });
  console.log(`        SPI: ${p.parcels.map((x) => x.parcel_spi).join(', ') || '(none)'}`);
  console.log(`        area(s): ${JSON.stringify(p.parcel_area_sqm)} m²`);
  check('returned at least one parcel', p.parcels.length > 0, p.parcels);
  check('parcel has an SPI', p.parcels.some((x) => !!x.parcel_spi), p.parcels);
  if (p.parcel_area_total_sqm != null) {
    check('land area is plausible (20 m² – 1,000,000 m²)',
      p.parcel_area_total_sqm > 20 && p.parcel_area_total_sqm < 1_000_000,
      p.parcel_area_total_sqm);
    check('land area is NOT Web-Mercator inflated (a suburban lot under 5,000 m²)',
      p.parcel_area_total_sqm < 5000, p.parcel_area_total_sqm);
  } else {
    check('land area was returned', false, 'parcel_area_total_sqm was null');
  }
} catch (e) {
  check('parcel query did not throw', false, e.message);
}

// -------------------------------------------------------------- 4. full screen
section('4. Full site screen');
try {
  const s = await siteScreen({ address: '75 Main Street, Pakenham' });
  console.log(`        gating items: ${s.gating_item_count}`);
  s.gating_items.forEach((g) => console.log(`          · ${g.slice(0, 90)}`));
  check('planning section populated', !!s.planning && s.planning.zones.length > 0);
  check('contamination section present', !!s.contamination);
  check('heritage section present', !!s.heritage);
  check('flood section present', !!s.flood);
  check('growth section present', !!s.growth_and_gaic);
  check('attribution present', typeof s.attribution === 'string' && s.attribution.includes('CC BY 4.0'));
  if (s.errors) console.log(`        upstream errors: ${JSON.stringify(s.errors)}`);
  check('no more than two upstream services failed',
    !s.errors || Object.keys(s.errors).length <= 2, s.errors);
} catch (e) {
  check('site screen did not throw', false, e.message);
}

// ------------------------------------------------------------------- 5. rubbish
section('5. Failure behaviour');
try {
  const r = await findAddress({ address: 'zzzz not a real street qqq' });
  check('nonsense address returns zero candidates, not an invented one',
    r.match_count === 0, r.candidates);
  check('nonsense address explains itself',
    r.caveats.some((c) => c.includes('No Vicmap address matched')), r.caveats);
} catch (e) {
  check('nonsense address handled without throwing', false, e.message);
}

// --------------------------------------------------------------------- summary
console.log(`\n${'='.repeat(72)}`);
console.log(`${passed} passed, ${failed} failed`);
if (failed) {
  console.log('\nFailures:');
  failures.forEach((f) => console.log(`  · ${f.name}`));
  console.log('\nDo NOT connect this to Claude until the spatial filter test passes.');
  process.exit(1);
}
console.log('\nAll checks passed. Safe to deploy and connect.');
