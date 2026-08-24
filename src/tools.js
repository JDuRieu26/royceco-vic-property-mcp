import { SERVICES, ATTRIBUTION, AUTHORITATIVE_SOURCES } from './services.js';
import {
  queryAtPoint, queryWhere, sqlLiteral, settleLimited, foldResults,
} from './arcgis.js';

const STANDING_CAVEAT =
  'Open government spatial data. Indicative only — it is not a substitute for a ' +
  'dated VicPlan planning property report, a LANDATA title search, or a council ' +
  'property enquiry. Cite the authoritative source in any report.';

// --------------------------------------------------------------- address parse
const STATE_RE = /\b(VIC|VICTORIA)\b/gi;

/**
 * Road-type tokens, used to split a comma-less address into road and locality.
 * Vicmap stores road_name and road_type separately, so "MAIN STREET PAKENHAM"
 * must become road_name MAIN, road_type STREET, locality PAKENHAM.
 */
const ROAD_TYPES = new Set([
  'ROAD', 'RD', 'STREET', 'ST', 'AVENUE', 'AVE', 'AV', 'DRIVE', 'DR', 'COURT',
  'CT', 'CRESCENT', 'CRES', 'CR', 'PLACE', 'PL', 'PARADE', 'PDE', 'LANE', 'LN',
  'TERRACE', 'TCE', 'CLOSE', 'CL', 'WAY', 'WY', 'BOULEVARD', 'BVD', 'BLVD',
  'HIGHWAY', 'HWY', 'CIRCUIT', 'CCT', 'ESPLANADE', 'ESP', 'GROVE', 'GR', 'GRV',
  'RISE', 'WALK', 'MEWS', 'SQUARE', 'SQ', 'TRACK', 'TRK', 'PARKWAY', 'PWY',
  'PROMENADE', 'PROM', 'ALLEY', 'ARCADE', 'BEND', 'BRAE', 'BREAK', 'CHASE',
  'CIRCLE', 'CONCOURSE', 'COVE', 'CUTTING', 'DELL', 'ENTRANCE', 'FIRETRAIL',
  'GARDENS', 'GDNS', 'GATE', 'GLADE', 'GLEN', 'GREEN', 'HEIGHTS', 'HTS',
  'ISLAND', 'JUNCTION', 'KEY', 'LINK', 'LOOP', 'MALL', 'NOOK', 'OUTLOOK',
  'PASS', 'PATH', 'PLAZA', 'POCKET', 'POINT', 'PORT', 'QUAY', 'QUAYS', 'REACH',
  'RESERVE', 'REST', 'RIDGE', 'RING', 'ROW', 'RUN', 'SLOPE', 'SPUR', 'STRIP',
  'TRAIL', 'TURN', 'VALE', 'VIEW', 'VISTA', 'WATERS', 'WHARF', 'YARD',
]);

/** Split "MAIN STREET PAKENHAM" into { road: 'MAIN STREET', locality: 'PAKENHAM' }. */
function splitRoadAndLocality(text) {
  const tokens = text.split(' ').filter(Boolean);
  let lastTypeIdx = -1;
  for (let i = 0; i < tokens.length; i += 1) {
    if (ROAD_TYPES.has(tokens[i])) lastTypeIdx = i;
  }
  // A road type in the final position means no locality was supplied.
  if (lastTypeIdx === -1 || lastTypeIdx === tokens.length - 1) {
    return { road: tokens.join(' '), locality: null };
  }
  return {
    road: tokens.slice(0, lastTypeIdx + 1).join(' '),
    locality: tokens.slice(lastTypeIdx + 1).join(' '),
  };
}

/** Strip a trailing road-type token: "TOORAK ROAD" → "TOORAK". */
function roadNameOnly(road) {
  const tokens = String(road || '').split(' ').filter(Boolean);
  if (tokens.length > 1 && ROAD_TYPES.has(tokens[tokens.length - 1])) {
    return tokens.slice(0, -1).join(' ');
  }
  return tokens.join(' ');
}

/** Best-effort structured parse of an Australian street address. */
export function parseAddress(raw) {
  let s = String(raw || '').trim().toUpperCase();
  s = s.replace(STATE_RE, ' ');
  const pcMatch = s.match(/\b(\d{4})\b\s*$/);
  const postcode = pcMatch ? pcMatch[1] : null;
  if (pcMatch) s = s.slice(0, pcMatch.index);
  s = s.replace(/\s+/g, ' ').trim().replace(/,\s*$/, '');

  let street = s;
  let locality = null;
  if (s.includes(',')) {
    const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
    street = parts[0];
    locality = parts.slice(1).join(' ').trim() || null;
  }

  // Leading unit: "9/209 ..." or "UNIT 9 209 ..."
  let unit = null;
  let m = street.match(/^(\d+[A-Z]?)\s*\/\s*(.*)$/);
  if (m) { unit = m[1]; street = m[2]; }
  else {
    m = street.match(/^(?:UNIT|APT|SUITE|SHOP|LEVEL)\s+(\w+)[\s,]+(.*)$/);
    if (m) { unit = m[1]; street = m[2]; }
  }

  // House number, optionally a range "12-14"
  let houseNumber = null;
  let houseSuffix = null;
  m = street.match(/^(\d+)\s*(?:-\s*\d+)?\s*([A-Z])?\s+(.*)$/);
  let road = street;
  if (m) {
    houseNumber = parseInt(m[1], 10);
    houseSuffix = m[2] || null;
    road = m[3];
  }

  road = road.replace(/\s+/g, ' ').trim();

  // No comma was supplied, so the locality is still glued to the road name.
  if (!locality && road) {
    const split = splitRoadAndLocality(road);
    road = split.road;
    locality = split.locality;
  }

  return {
    unit,
    houseNumber,
    houseSuffix,
    road,
    roadName: roadNameOnly(road),
    locality,
    postcode,
    normalised: s.replace(/,/g, ' ').replace(/\s+/g, ' ').trim(),
  };
}

function buildAddressWheres(p) {
  const wheres = [];
  // 1. structured — most precise
  const roadName = p.roadName || (p.road || '').split(' ')[0];
  if (p.houseNumber && roadName) {
    const clauses = [
      `house_number_1 = ${p.houseNumber}`,
      `UPPER(road_name) LIKE ${sqlLiteral(roadName + '%')}`,
    ];
    if (p.locality) clauses.push(`UPPER(locality_name) = ${sqlLiteral(p.locality)}`);
    if (p.postcode) clauses.push(`postcode = ${sqlLiteral(p.postcode)}`);
    wheres.push(clauses.join(' AND '));
    // Same, but drop the postcode — postcodes in user input are often wrong.
    if (p.postcode && p.locality) {
      wheres.push(clauses.filter((c) => !c.startsWith('postcode')).join(' AND '));
    }
  }
  // 2. loose — whole-string contains
  if (p.normalised) {
    const loose = [`UPPER(ezi_address) LIKE ${sqlLiteral('%' + p.normalised + '%')}`];
    if (p.postcode) loose.push(`postcode = ${sqlLiteral(p.postcode)}`);
    wheres.push(loose.join(' AND '));
  }
  // 3. loosest — number + road only, no locality
  if (p.houseNumber && roadName) {
    wheres.push(
      `house_number_1 = ${p.houseNumber} AND UPPER(road_name) LIKE ${sqlLiteral(roadName + '%')}`,
    );
  }
  return [...new Set(wheres)];
}

/** Resolve an address string to Vicmap candidates with coordinates. */
export async function findAddress({ address, limit = 10 } = {}) {
  if (!address || !String(address).trim()) {
    throw new Error('`address` is required. Pass a Victorian street address, e.g. "209 Toorak Road, South Yarra".');
  }
  const parsed = parseAddress(address);
  const wheres = buildAddressWheres(parsed);
  let features = [];
  let matchedWhere = null;

  for (const where of wheres) {
    features = await queryWhere(SERVICES.address, where, {
      returnGeometry: true, limit, orderBy: 'is_primary DESC',
    });
    if (features.length) { matchedWhere = where; break; }
  }

  const candidates = features.map((f) => ({
    ezi_address: f.attributes.ezi_address,
    locality: f.attributes.locality_name,
    postcode: f.attributes.postcode,
    address_pfi: f.attributes.pfi,
    property_pfi: f.attributes.property_pfi,
    is_primary: f.attributes.is_primary,
    property_status: f.attributes.property_status,
    lon: f.geometry ? Number(f.geometry.x.toFixed(6)) : null,
    lat: f.geometry ? Number(f.geometry.y.toFixed(6)) : null,
  }));

  return {
    query: address,
    parsed,
    match_count: candidates.length,
    candidates,
    matched_expression: matchedWhere,
    caveats: [
      candidates.length === 0
        ? 'No Vicmap address matched. Try a simpler form ("209 Toorak Road South Yarra"), or supply coordinates directly.'
        : 'Vicmap addresses are geocoded to a point on the property, not the building entrance.',
      candidates.length > 1
        ? 'Multiple candidates returned — confirm which one before relying on downstream results.'
        : null,
      STANDING_CAVEAT,
    ].filter(Boolean),
    attribution: ATTRIBUTION,
  };
}

/** Resolve either an address or explicit coordinates to a point. */
async function resolvePoint(args) {
  if (args.lat != null && args.lon != null) {
    return { lon: Number(args.lon), lat: Number(args.lat), resolved_from: 'coordinates' };
  }
  if (!args.address) {
    throw new Error('Provide either `address`, or both `lat` and `lon`.');
  }
  const res = await findAddress({ address: args.address, limit: 5 });
  const best = res.candidates.find((c) => c.lat != null);
  if (!best) {
    const e = new Error(
      `Could not resolve "${args.address}" to a Victorian address. ` +
      'Try "<number> <road> <suburb>", or pass lat/lon.',
    );
    e.detail = res;
    throw e;
  }
  return {
    lon: best.lon,
    lat: best.lat,
    resolved_from: 'address',
    resolved_address: best.ezi_address,
    property_pfi: best.property_pfi,
    ambiguous: res.match_count > 1 ? res.candidates.slice(0, 5) : undefined,
  };
}

// ------------------------------------------------------------------- planning
export async function planningControls(args) {
  const pt = await resolvePoint(args);
  const settled = await settleLimited([
    { key: 'zone', run: () => queryAtPoint(SERVICES.zone, pt.lon, pt.lat) },
    { key: 'overlays', run: () => queryAtPoint(SERVICES.overlay, pt.lon, pt.lat, { limit: 60 }) },
    { key: 'ugb', run: () => queryAtPoint(SERVICES.ugb, pt.lon, pt.lat, { limit: 2 }) },
    { key: 'uga', run: () => queryAtPoint(SERVICES.uga, pt.lon, pt.lat, { limit: 2 }) },
    { key: 'bushfire_prone', run: () => queryAtPoint(SERVICES.bushfireProne, pt.lon, pt.lat, { limit: 2 }) },
  ]);
  const { data, errors } = foldResults(settled);

  const zones = (data.zone || []).map((f) => ({
    zone_code: f.attributes.zone_code,
    zone_description: f.attributes.zone_description,
    zone_status: f.attributes.zone_status,
    planning_scheme: f.attributes.lga,
    gazetted: f.attributes.gaz_begin_date,
  }));
  const overlays = (data.overlays || []).map((f) => ({
    overlay_code: f.attributes.zone_code,
    overlay_description: f.attributes.zone_description,
    status: f.attributes.zone_status,
    gazetted: f.attributes.gaz_begin_date,
  }));

  return {
    point: pt,
    planning_scheme: zones[0] ? zones[0].planning_scheme : null,
    zones,
    overlay_count: overlays.length,
    overlays,
    inside_urban_growth_boundary: (data.ugb || []).length > 0,
    inside_urban_growth_area: (data.uga || []).length > 0,
    bushfire_prone_area: (data.bushfire_prone || []).length > 0,
    errors: Object.keys(errors).length ? errors : undefined,
    caveats: [
      'Zone and overlay geometry is indicative. The legal control is the planning scheme text and the gazetted maps.',
      'An overlay returned here may cover only part of the site. Check the extent on VicPlan before scoping a permit strategy.',
      'Bushfire Prone Area is a building-control trigger and is separate from the Bushfire Management Overlay (BMO), which appears in the overlay list.',
      STANDING_CAVEAT,
    ],
    authoritative_source: AUTHORITATIVE_SOURCES.planningPropertyReport,
    planning_scheme_text: AUTHORITATIVE_SOURCES.planningSchemes,
    attribution: ATTRIBUTION,
  };
}

// --------------------------------------------------------------------- parcel
export async function parcelDetails(args) {
  const pt = await resolvePoint(args);
  const settled = await settleLimited([
    { key: 'parcel', run: () => queryAtPoint(SERVICES.parcel, pt.lon, pt.lat, { limit: 20 }) },
    // metric SR — true square metres
    { key: 'parcel_metric', run: () => queryAtPoint(SERVICES.parcelProjected, pt.lon, pt.lat, { outSR: 3111, limit: 20 }) },
    { key: 'property_metric', run: () => queryAtPoint(SERVICES.propertyProjected, pt.lon, pt.lat, { outSR: 3111, limit: 10 }) },
    { key: 'easements', run: () => queryAtPoint(SERVICES.easements, pt.lon, pt.lat, { limit: 30 }) },
    { key: 'crown_land', run: () => queryAtPoint(SERVICES.crownLand, pt.lon, pt.lat, { limit: 10 }) },
    { key: 'property_address', run: () => queryAtPoint(SERVICES.propertyAddress, pt.lon, pt.lat, { limit: 10 }) },
  ]);
  const { data, errors } = foldResults(settled);

  const areaFrom = (feats) => feats
    .map((f) => f.attributes.shape_area)
    .filter((a) => typeof a === 'number')
    .map((a) => Math.round(a));

  const parcels = (data.parcel || []).map((f) => ({
    parcel_spi: f.attributes.parcel_spi,
    parcel_pfi: f.attributes.parcel_pfi,
    plan_number: f.attributes.parcel_plan_number,
    lot_number: f.attributes.parcel_lot_number,
    crown_status: f.attributes.parcel_crown_status,
    status: f.attributes.parcel_status,
    further_description: f.attributes.parcel_further_description,
  }));

  const parcelAreas = areaFrom(data.parcel_metric || []);
  const propertyAreas = areaFrom(data.property_metric || []);

  return {
    point: pt,
    parcels,
    parcel_area_sqm: parcelAreas.length ? parcelAreas : null,
    parcel_area_total_sqm: parcelAreas.length ? parcelAreas.reduce((a, b) => a + b, 0) : null,
    property_area_sqm: propertyAreas.length ? propertyAreas : null,
    council_property_number: (data.property_address || [])
      .map((f) => f.attributes.prop_propnum).filter(Boolean),
    easements: (data.easements || []).map((f) => f.attributes),
    easement_present: (data.easements || []).length > 0,
    crown_land: (data.crown_land || []).map((f) => ({
      tenure: f.attributes.tenure,
      tenure_type: f.attributes.tenure_type_dc,
      act: f.attributes.act,
    })),
    errors: Object.keys(errors).length ? errors : undefined,
    caveats: [
      'Areas are computed from Vicmap parcel geometry in VicGrid94 (metric) and are APPROXIMATE. The title area on the plan of subdivision governs — never quote a spatial area as the title area in a report.',
      'Multiple parcels at one point usually means a multi-lot property, stratum or accessory lot. Reconcile against the plan.',
      'The easement layer is a mapping layer, not the title. Registered easements, covenants and s173 agreements must come from a LANDATA title search and the s32.',
      STANDING_CAVEAT,
    ],
    authoritative_source: AUTHORITATIVE_SOURCES.title,
    attribution: ATTRIBUTION,
  };
}

// -------------------------------------------------------------- contamination
export async function contaminationScreen(args) {
  const pt = await resolvePoint(args);
  const settled = await settleLimited([
    { key: 'priority_sites', run: () => queryAtPoint(SERVICES.psrPolygon, pt.lon, pt.lat, { limit: 20 }) },
    { key: 'epa_audits', run: () => queryAtPoint(SERVICES.epaAuditPolygon, pt.lon, pt.lat, { limit: 20 }) },
    { key: 'epa_licences', run: () => queryAtPoint(SERVICES.epaLicencePolygon, pt.lon, pt.lat, { limit: 20 }) },
    { key: 'landfills', run: () => queryAtPoint(SERVICES.landfillPolygon, pt.lon, pt.lat, { limit: 20 }) },
    { key: 'prsa', run: () => queryAtPoint(SERVICES.prsaPolygon, pt.lon, pt.lat, { limit: 20 }) },
    { key: 'groundwater_restricted', run: () => queryAtPoint(SERVICES.groundwaterRestricted, pt.lon, pt.lat, { limit: 10 }) },
    { key: 'overlays', run: () => queryAtPoint(SERVICES.overlay, pt.lon, pt.lat, { limit: 60 }) },
  ]);
  const { data, errors } = foldResults(settled);

  const eao = (data.overlays || [])
    .filter((f) => String(f.attributes.zone_code || '').toUpperCase().startsWith('EAO'));

  const hits = {
    priority_sites: (data.priority_sites || []).map((f) => ({
      address: f.attributes.address,
      suburb: f.attributes.suburb,
      municipality: f.attributes.municipality,
      issue: f.attributes.issue,
      notice_number: f.attributes.notice_number,
      description: f.attributes.psr_description,
      management: f.attributes.psr_management,
      extracted: f.attributes.data_extracted_on,
    })),
    epa_audits: (data.epa_audits || []).map((f) => f.attributes),
    epa_licences: (data.epa_licences || []).map((f) => f.attributes),
    landfills: (data.landfills || []).map((f) => f.attributes),
    prsa: (data.prsa || []).map((f) => f.attributes),
    groundwater_restricted_use_zone: (data.groundwater_restricted || []).map((f) => f.attributes),
    environmental_audit_overlay: eao.map((f) => ({
      code: f.attributes.zone_code,
      description: f.attributes.zone_description,
    })),
  };

  const flags = Object.entries(hits)
    .filter(([, v]) => Array.isArray(v) && v.length > 0)
    .map(([k]) => k);

  return {
    point: pt,
    any_hit: flags.length > 0,
    hit_categories: flags,
    ...hits,
    errors: Object.keys(errors).length ? errors : undefined,
    caveats: [
      'A NIL result is NOT a clean bill of health. These registers record known and reported sites only. Absence of a listing does not mean absence of contamination.',
      'The decisive indicators are historical land use — service station, dry cleaner, panel shop, foundry, orchard, market garden, landfill, fill. Check historical aerials and the title history regardless of what this returns.',
      'PFAS is not covered by any of these layers. Screen separately for airports, defence sites, fire training grounds and landfills in the vicinity.',
      'An Environmental Audit Overlay means a statutory audit or preliminary risk screen is required before a sensitive use. Treat any EAO hit as a gating item.',
      STANDING_CAVEAT,
    ],
    authoritative_source: AUTHORITATIVE_SOURCES.epaPrioritySites,
    attribution: ATTRIBUTION,
  };
}

// ------------------------------------------------------------------- heritage
export async function heritageScreen(args) {
  const pt = await resolvePoint(args);
  const settled = await settleLimited([
    { key: 'heritage_register', run: () => queryAtPoint(SERVICES.heritageRegister, pt.lon, pt.lat, { limit: 10 }) },
    { key: 'heritage_inventory', run: () => queryAtPoint(SERVICES.heritageInventory, pt.lon, pt.lat, { limit: 10 }) },
    { key: 'aboriginal_sensitivity', run: () => queryAtPoint(SERVICES.aboriginalSensitivity, pt.lon, pt.lat, { limit: 5 }) },
    { key: 'registered_aboriginal_party', run: () => queryAtPoint(SERVICES.registeredAboriginalParty, pt.lon, pt.lat, { limit: 5 }) },
    { key: 'overlays', run: () => queryAtPoint(SERVICES.overlay, pt.lon, pt.lat, { limit: 60 }) },
  ]);
  const { data, errors } = foldResults(settled);

  const ho = (data.overlays || [])
    .filter((f) => String(f.attributes.zone_code || '').toUpperCase().startsWith('HO'));

  const sensitive = (data.aboriginal_sensitivity || []).length > 0;

  return {
    point: pt,
    victorian_heritage_register: (data.heritage_register || []).map((f) => ({
      vhr_number: f.attributes.vhr_num,
      site_name: f.attributes.site_name,
      hermes_number: f.attributes.hermes_num,
    })),
    heritage_inventory: (data.heritage_inventory || []).map((f) => f.attributes),
    heritage_overlay: ho.map((f) => ({
      code: f.attributes.zone_code,
      description: f.attributes.zone_description,
    })),
    aboriginal_cultural_heritage_sensitivity: sensitive,
    sensitivity_detail: (data.aboriginal_sensitivity || []).map((f) => f.attributes),
    registered_aboriginal_party: (data.registered_aboriginal_party || []).map((f) => f.attributes),
    errors: Object.keys(errors).length ? errors : undefined,
    caveats: [
      'Areas of cultural heritage sensitivity are one limb of the CHMP test. A mandatory CHMP arises where a high-impact activity is proposed in an area of sensitivity that is not already significantly disturbed. A planning permit CANNOT lawfully issue while a required CHMP is outstanding — treat any sensitivity hit as a gating item and get a heritage advisor.',
      'The Victorian Heritage Register (VHR) is the state statutory register and is separate from the Heritage Overlay (HO) in the planning scheme. A site can be in one, both or neither.',
      'A Heritage Overlay is a demolition-refusal risk, not merely a design constraint.',
      STANDING_CAVEAT,
    ],
    authoritative_source: AUTHORITATIVE_SOURCES.heritageRegister,
    attribution: ATTRIBUTION,
  };
}

// -------------------------------------------------------------- growth / GAIC
export async function growthAndGaicScreen(args) {
  const pt = await resolvePoint(args);
  const settled = await settleLimited([
    { key: 'ugb', run: () => queryAtPoint(SERVICES.urbanGrowthBoundary, pt.lon, pt.lat, { limit: 3 }) },
    { key: 'land_added_to_ugb', run: () => queryAtPoint(SERVICES.landAddedToUgb, pt.lon, pt.lat, { limit: 5 }) },
    { key: 'potential_gaic_land', run: () => queryAtPoint(SERVICES.potentialGaicLand, pt.lon, pt.lat, { limit: 5 }) },
    { key: 'psp_boundary', run: () => queryAtPoint(SERVICES.pspBoundary, pt.lon, pt.lat, { limit: 5 }) },
    { key: 'zone', run: () => queryAtPoint(SERVICES.zone, pt.lon, pt.lat) },
  ]);
  const { data, errors } = foldResults(settled);

  const zoneCodes = (data.zone || []).map((f) => f.attributes.zone_code);

  return {
    point: pt,
    inside_urban_growth_boundary: (data.ugb || []).length > 0,
    land_added_to_ugb_since_2005: (data.land_added_to_ugb || []).length > 0,
    land_added_detail: (data.land_added_to_ugb || []).map((f) => f.attributes),
    potential_gaic_land: (data.potential_gaic_land || []).length > 0,
    potential_gaic_detail: (data.potential_gaic_land || []).map((f) => f.attributes),
    precinct_structure_plan: (data.psp_boundary || []).map((f) => f.attributes),
    inside_psp: (data.psp_boundary || []).length > 0,
    zone_codes: zoneCodes,
    urban_growth_zone: zoneCodes.some((z) => String(z).toUpperCase().startsWith('UGZ')),
    errors: Object.keys(errors).length ? errors : undefined,
    caveats: [
      'GAIC liability is a TRANSACTION question, not only a geography question. Whether it is payable, deferred, already paid, or crystallises on this transfer depends on the dealing history of the land. This screen is indicative only — confirm with the SRO and a GAIC certificate.',
      'A deferred GAIC liability attaching to the land, undisclosed by the vendor, is a known deal-killer. Ask for the certificate.',
      '"Potential GAIC land" is a VPA-published indicative layer, not a statutory boundary.',
      'Land inside a PSP is not necessarily developable now — check the sequencing and the approved plan.',
      STANDING_CAVEAT,
    ],
    authoritative_source: AUTHORITATIVE_SOURCES.gaic,
    attribution: ATTRIBUTION,
  };
}

// -------------------------------------------------------------------- flood
export async function floodScreen(args) {
  const pt = await resolvePoint(args);
  const settled = await settleLimited([
    { key: 'flood_100', run: () => queryAtPoint(SERVICES.flood100, pt.lon, pt.lat, { limit: 10 }) },
    { key: 'flood_history', run: () => queryAtPoint(SERVICES.floodHistory, pt.lon, pt.lat, { limit: 10 }) },
    { key: 'overlays', run: () => queryAtPoint(SERVICES.overlay, pt.lon, pt.lat, { limit: 60 }) },
  ]);
  const { data, errors } = foldResults(settled);

  const FLOOD_OVERLAYS = ['LSIO', 'SBO', 'FO', 'RFO', 'UFZ'];
  const floodOverlays = (data.overlays || []).filter((f) => {
    const c = String(f.attributes.zone_code || '').toUpperCase();
    return FLOOD_OVERLAYS.some((p) => c.startsWith(p));
  });

  return {
    point: pt,
    statutory_flood_overlays: floodOverlays.map((f) => ({
      code: f.attributes.zone_code,
      description: f.attributes.zone_description,
    })),
    in_statutory_flood_control: floodOverlays.length > 0,
    modelled_1_in_100_extent: (data.flood_100 || []).map((f) => ({
      ari: f.attributes.ari,
      method: f.attributes.method,
      reliability: f.attributes.reliability,
      source: f.attributes.source,
      study: f.attributes.studyid,
    })),
    in_modelled_1_in_100: (data.flood_100 || []).length > 0,
    historical_flood_extents: (data.flood_history || []).map((f) => ({
      start_date: f.attributes.start_date,
      method: f.attributes.method,
      reliability: f.attributes.reliability,
      source: f.attributes.source,
    })),
    errors: Object.keys(errors).length ? errors : undefined,
    caveats: [
      'The STATUTORY control is the planning overlay (LSIO, SBO, FO, RFO, UFZ). The Victorian Flood Database is modelled extent and carries no legal effect by itself.',
      'Flood Database coverage is uneven and reliability varies — always read the `reliability` and `method` values rather than treating a polygon as authoritative.',
      'A NIL result may mean "not modelled" rather than "not flood affected". Absence of coverage is not absence of risk.',
      'Where a flood control applies, obtain the finished floor level requirement from the floodplain authority (often Melbourne Water in metropolitan Melbourne) before testing feasibility — required levels routinely break basement and ground-floor retail layouts.',
      STANDING_CAVEAT,
    ],
    authoritative_source: AUTHORITATIVE_SOURCES.planningPropertyReport,
    attribution: ATTRIBUTION,
  };
}

// ---------------------------------------------------------------- full screen
export async function siteScreen(args) {
  const pt = await resolvePoint(args);
  const base = { lat: pt.lat, lon: pt.lon };
  const settled = await settleLimited([
    { key: 'planning', run: () => planningControls(base) },
    { key: 'parcel', run: () => parcelDetails(base) },
    { key: 'contamination', run: () => contaminationScreen(base) },
    { key: 'heritage', run: () => heritageScreen(base) },
    { key: 'flood', run: () => floodScreen(base) },
    { key: 'growth', run: () => growthAndGaicScreen(base) },
  ]);
  const { data, errors } = foldResults(settled);

  // Gating items an analyst must not miss.
  const gating = [];
  if (data.heritage && data.heritage.aboriginal_cultural_heritage_sensitivity) {
    gating.push('Area of Aboriginal cultural heritage sensitivity — a CHMP may be mandatory, and a planning permit cannot lawfully issue while a required CHMP is outstanding.');
  }
  if (data.contamination && data.contamination.environmental_audit_overlay?.length) {
    gating.push('Environmental Audit Overlay — statutory audit or preliminary risk screen required before a sensitive use.');
  }
  if (data.contamination && data.contamination.any_hit) {
    gating.push(`Contamination register hit(s): ${data.contamination.hit_categories.join(', ')}.`);
  }
  if (data.heritage && (data.heritage.heritage_overlay?.length || data.heritage.victorian_heritage_register?.length)) {
    gating.push('Heritage control — demolition-refusal risk, not just a design constraint.');
  }
  if (data.flood && data.flood.in_statutory_flood_control) {
    gating.push(`Statutory flood control: ${data.flood.statutory_flood_overlays.map((o) => o.code).join(', ')} — obtain the required finished floor level before testing feasibility.`);
  }
  if (data.growth && data.growth.potential_gaic_land) {
    gating.push('Potentially GAIC-liable land — obtain a GAIC certificate and check for a deferred liability.');
  }
  if (data.planning && data.planning.bushfire_prone_area) {
    gating.push('Bushfire Prone Area — building-control obligations apply.');
  }
  if (data.parcel && data.parcel.easement_present) {
    gating.push('Mapped easement over the land — plot it against the developable envelope and check build-over consent.');
  }
  if (data.parcel && data.parcel.crown_land?.length) {
    gating.push('Crown land tenure recorded at this point — confirm tenure and any reservation.');
  }

  return {
    resolved: pt,
    gating_items: gating,
    gating_item_count: gating.length,
    planning: data.planning,
    parcel: data.parcel,
    heritage: data.heritage,
    contamination: data.contamination,
    flood: data.flood,
    growth_and_gaic: data.growth,
    errors: Object.keys(errors).length ? errors : undefined,
    next_steps: [
      'Obtain a dated VicPlan planning property report and attach the PDF to the deal file — that is the citable record, not this screen.',
      'Order a LANDATA title search, plan and copies of every registered instrument. Easements, covenants and s173 agreements come from the title, not from a mapping layer.',
      'Read the s32 and the contract against the checklist.',
      'Where a gating item is listed above, price it or condition on it before going unconditional.',
    ],
    caveats: [STANDING_CAVEAT],
    attribution: ATTRIBUTION,
  };
}

// ------------------------------------------------------------------ registry
export const TOOLS = [
  {
    name: 'vic_site_screen',
    description:
      'Full Victorian site screen at one address or coordinate: planning zone and overlays, ' +
      'parcel identifiers and approximate area, easements, heritage (VHR, Heritage Overlay, ' +
      'Aboriginal cultural heritage sensitivity), contamination registers (EPA Priority Sites, ' +
      'audits, licences, landfills), flood (statutory overlays and modelled extent), and growth ' +
      'area / GAIC indicators. Returns a gating_items list of issues that must be priced or ' +
      'conditioned before going unconditional. Use this first on any new Victorian deal.',
    schema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Victorian street address, e.g. "209 Toorak Road, South Yarra"' },
        lat: { type: 'number', description: 'Latitude (WGS84). Use with lon instead of address.' },
        lon: { type: 'number', description: 'Longitude (WGS84).' },
      },
    },
    handler: siteScreen,
  },
  {
    name: 'vic_find_address',
    description:
      'Resolve a Victorian address to Vicmap address candidates with coordinates, address PFI and ' +
      'property PFI. Use when an address is ambiguous or a site screen failed to resolve it.',
    schema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Address text to search for.' },
        limit: { type: 'number', description: 'Max candidates (default 10).' },
      },
      required: ['address'],
    },
    handler: findAddress,
  },
  {
    name: 'vic_planning_controls',
    description:
      'Planning zone and every overlay at a point, plus urban growth boundary, urban growth area ' +
      'and bushfire prone area status. Faster than a full site screen when only planning controls ' +
      'are needed.',
    schema: {
      type: 'object',
      properties: {
        address: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' },
      },
    },
    handler: planningControls,
  },
  {
    name: 'vic_parcel_details',
    description:
      'Parcel identifiers (SPI, PFI, plan and lot number), approximate land area in true square ' +
      'metres, council property number, mapped easements and Crown land tenure at a point.',
    schema: {
      type: 'object',
      properties: {
        address: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' },
      },
    },
    handler: parcelDetails,
  },
  {
    name: 'vic_contamination_screen',
    description:
      'Environmental screen: EPA Priority Sites Register, EPA audits and licences, landfill ' +
      'register, PRSA, groundwater quality restricted use zones, and the Environmental Audit ' +
      'Overlay. A nil result is not a clean bill of health — read the caveats.',
    schema: {
      type: 'object',
      properties: {
        address: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' },
      },
    },
    handler: contaminationScreen,
  },
  {
    name: 'vic_heritage_screen',
    description:
      'Heritage screen: Victorian Heritage Register, Heritage Inventory, Heritage Overlay, areas ' +
      'of Aboriginal cultural heritage sensitivity and Registered Aboriginal Parties. Use to test ' +
      'CHMP exposure and demolition risk.',
    schema: {
      type: 'object',
      properties: {
        address: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' },
      },
    },
    handler: heritageScreen,
  },
  {
    name: 'vic_flood_screen',
    description:
      'Flood screen: statutory flood overlays (LSIO, SBO, FO, RFO, UFZ) and modelled extents from ' +
      'the Victorian Flood Database, including reliability and method. The overlay is the legal ' +
      'control; the database is modelling.',
    schema: {
      type: 'object',
      properties: {
        address: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' },
      },
    },
    handler: floodScreen,
  },
  {
    name: 'vic_growth_and_gaic_screen',
    description:
      'Growth area screen: urban growth boundary, land added to the UGB since 2005, VPA potential ' +
      'GAIC land, Precinct Structure Plan boundary and Urban Growth Zone. Indicative for GAIC — ' +
      'liability depends on the transaction history, so obtain a GAIC certificate.',
    schema: {
      type: 'object',
      properties: {
        address: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' },
      },
    },
    handler: growthAndGaicScreen,
  },
];
