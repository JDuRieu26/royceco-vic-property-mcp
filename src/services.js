/**
 * Verified Victorian open spatial endpoints.
 *
 * Every URL and layer ID in this file was read from the live service metadata on
 * 17 August 2026. Do not add an endpoint here without confirming it the same way
 * — a wrong endpoint produces a plausible wrong answer, which is worse than an
 * error.
 *
 * Field-name case is NOT consistent between servers:
 *   - services-ap1 hosted FeatureServers  → lowercase  (parcel_spi, ezi_address)
 *   - plan-gis / spatial.planning MapServers → UPPERCASE (PARCEL_SPI, EZI_ADDRESS)
 * Everything is lowercased on ingest by `normaliseAttrs()`, so downstream code
 * only ever sees lowercase keys.
 *
 * Coordinate reference systems vary per server. Where an area is needed we query
 * a projected (metric) service — never a Web Mercator one, where Shape__Area is
 * inflated by ~1.6x at Victorian latitudes.
 */

const AP1 = 'https://services-ap1.arcgis.com/P744lA0wf4LlBZ84/ArcGIS/rest/services';
const PLANNING = 'https://spatial.planning.vic.gov.au/gis/rest/services';
const VICPLAN = 'https://plan-gis.mapshare.vic.gov.au/arcgis/rest/services';
const CORPGIS = 'https://corp-gis.mapshare.vic.gov.au/arcgis/rest/services';
const FLOOD = 'https://emap2.ffm.vic.gov.au/arcgis/rest/services';
const VPA = 'https://services5.arcgis.com/DmRfik4clMVydXO3/arcgis/rest/services';

export const SERVICES = {
  // ---------------------------------------------------------------- address
  address: {
    url: `${AP1}/Vicmap_Address/FeatureServer/0`,
    max: 2000,
    fields: [
      'pfi', 'property_pfi', 'ezi_address', 'locality_name', 'postcode',
      'lga_code', 'state', 'num_road_address', 'road_name', 'road_type',
      'house_number_1', 'house_suffix_1', 'blg_unit_id_1', 'is_primary',
      'property_status', 'address_class',
    ],
  },

  // property polygon joined to address — one call, no join needed
  propertyAddress: {
    url: `${AP1}/Vicmap_Property_Address/FeatureServer/0`,
    max: 2000,
    fields: [
      'prop_pfi', 'prop_propnum', 'prop_lga_code', 'prop_property_type',
      'add_ezi_address', 'add_locality_name', 'add_postcode', 'add_pfi',
    ],
  },

  // ------------------------------------------------------- parcel and area
  // Web Mercator — use for identifiers only. NEVER for area.
  parcel: {
    url: `${AP1}/Vicmap_Parcel/FeatureServer/0`,
    max: 2000,
    fields: [
      'parcel_pfi', 'parcel_spi', 'parcel_lga_code', 'parcel_plan_number',
      'parcel_lot_number', 'parcel_crown_status', 'parcel_status',
      'parcel_further_description', 'parcel_parish_code', 'parcel_township_code',
    ],
  },
  // VicGrid94 (3111), metric — Shape_Area here is true square metres.
  parcelProjected: {
    url: `${PLANNING}/property_and_parcel/MapServer/4`,
    max: 2000,
    areaField: 'shape_area',
    fields: ['*'],
  },
  propertyProjected: {
    url: `${PLANNING}/property_and_parcel/MapServer/3`,
    max: 2000,
    areaField: 'shape_area',
    fields: ['*'],
  },
  easements: {
    url: `${AP1}/Vicmap_Property_Easements_and_Road_Casements/FeatureServer/0`,
    max: 2000,
    fields: ['*'],
  },

  // ------------------------------------------------------------- planning
  zone: {
    url: `${AP1}/Vicmap_Planning/FeatureServer/3`,
    max: 2000,
    fields: [
      'zone_code', 'zone_description', 'zone_status', 'zone_num',
      'scheme_code', 'lga', 'lga_code', 'gaz_begin_date',
    ],
  },
  overlay: {
    url: `${AP1}/Vicmap_Planning/FeatureServer/2`,
    max: 2000,
    fields: [
      'zone_code', 'zone_description', 'zone_status', 'zone_num',
      'scheme_code', 'lga', 'lga_code', 'gaz_begin_date',
    ],
  },
  ugb: { url: `${AP1}/Vicmap_Planning/FeatureServer/0`, max: 2000, fields: ['*'] },
  uga: { url: `${AP1}/Vicmap_Planning/FeatureServer/1`, max: 2000, fields: ['*'] },
  bushfireProne: {
    url: `${AP1}/Vicmap_Planning/FeatureServer/9`,
    max: 2000,
    fields: ['*'],
  },

  // ------------------------------------------------------------- heritage
  heritageRegister: {
    url: `${VICPLAN}/Planning/VicPlan_Heritage/MapServer/2`,
    max: 1000,
    fields: ['vhr_num', 'vhi_num', 'site_name', 'hermes_num', 'heritage_object'],
  },
  heritageInventory: {
    url: `${VICPLAN}/Planning/VicPlan_Heritage/MapServer/1`,
    max: 1000,
    fields: ['*'],
  },
  aboriginalSensitivity: {
    url: `${VICPLAN}/Planning/VicPlan_Heritage/MapServer/3`,
    max: 1000,
    fields: ['sensitivity'],
  },
  registeredAboriginalParty: {
    url: `${VICPLAN}/Planning/VicPlan_Heritage/MapServer/4`,
    max: 1000,
    fields: ['*'],
  },

  // ----------------------------------------------------------------- flood
  // Statutory control is the overlay (LSIO/SBO/FO/RFO). This is modelled extent.
  flood100: {
    url: `${FLOOD}/Victorian_Flood_Database/MapServer/14`,
    max: 1000,
    fields: ['ari', 'method', 'reliability', 'source', 'studyid', 'scale'],
  },
  floodHistory: {
    url: `${FLOOD}/Victorian_Flood_Database/MapServer/9`,
    max: 1000,
    fields: ['start_date', 'method', 'reliability', 'source'],
  },

  // --------------------------------------------------- contamination / EPA
  psrPolygon: {
    url: `${CORPGIS}/VictoriaUnearthed/VicUnearthed/MapServer/25`,
    max: 2000,
    oidField: 'vdpid', // NOT OBJECTID
    fields: ['municipality', 'suburb', 'address', 'issue', 'notice_number',
             'psr_description', 'psr_management', 'data_extracted_on'],
  },
  psrPoint: {
    url: `${CORPGIS}/VictoriaUnearthed/VicUnearthed/MapServer/24`,
    max: 2000,
    fields: ['*'],
  },
  epaAuditPolygon: {
    url: `${CORPGIS}/VictoriaUnearthed/VicUnearthed/MapServer/6`,
    max: 2000,
    fields: ['*'],
  },
  epaLicencePolygon: {
    url: `${CORPGIS}/VictoriaUnearthed/VicUnearthed/MapServer/9`,
    max: 2000,
    fields: ['*'],
  },
  landfillPolygon: {
    url: `${CORPGIS}/VictoriaUnearthed/VicUnearthed/MapServer/3`,
    max: 2000,
    fields: ['*'],
  },
  prsaPolygon: {
    url: `${CORPGIS}/VictoriaUnearthed/VicUnearthed/MapServer/48`,
    max: 2000,
    fields: ['*'],
  },
  groundwaterRestricted: {
    url: `${CORPGIS}/VictoriaUnearthed/VicUnearthed/MapServer/27`,
    max: 2000,
    fields: ['*'],
  },

  // ------------------------------------------------------- growth and GAIC
  landAddedToUgb: {
    url: `${VICPLAN}/Planning/VicPlan_GrowthAreas/MapServer/3`,
    max: 1000,
    fields: ['*'],
  },
  urbanGrowthBoundary: {
    url: `${VICPLAN}/Planning/VicPlan_GrowthAreas/MapServer/1`,
    max: 1000,
    fields: ['*'],
  },
  potentialGaicLand: {
    url: `${VPA}/Potential_GAIC_Land/FeatureServer/0`,
    max: 2000,
    fields: ['*'],
  },
  pspBoundary: {
    url: `${VPA}/VPAGreenfieldPSPBoundary_ArcGIS_upload/FeatureServer/0`,
    max: 1000,
    fields: ['*'],
  },

  // ------------------------------------------------------------ crown land
  crownLand: {
    url: `${AP1}/Vicmap_Crown_Land_Tenure/FeatureServer/1`,
    max: 2000,
    fields: ['clten_pfi', 'tenure', 'tenure_type_dc', 'act', 'lga', 'z_level_dc'],
  },

  // ---------------------------------------------------------------- admin
  lga: {
    url: `${AP1}/Vicmap_Admin/FeatureServer/9`,
    max: 2000,
    fields: ['*'],
  },
  locality: {
    url: `${AP1}/Vicmap_Admin/FeatureServer/11`,
    max: 2000,
    fields: ['*'],
  },
};

/** Attribution required by CC BY 4.0. Emitted with every response. */
export const ATTRIBUTION = [
  'Contains Vicmap data © State of Victoria (Department of Transport and Planning), licensed under CC BY 4.0.',
  'Planning scheme, heritage and growth area data © State of Victoria (Department of Transport and Planning), CC BY 4.0.',
  'Victorian Flood Database © CFA, DEECA.',
  'Priority Sites Register and audit data © State of Victoria (EPA Victoria), CC BY 4.0.',
].join(' ');

/** Links to the authoritative record a report should actually cite. */
export const AUTHORITATIVE_SOURCES = {
  planningPropertyReport: 'https://mapshare.vic.gov.au/vicplan/',
  planningSchemes: 'https://planning-schemes.app.planning.vic.gov.au/',
  title: 'https://www.landata.vic.gov.au/',
  heritageRegister: 'https://vhd.heritagecouncil.vic.gov.au/',
  epaPrioritySites: 'https://www.epa.vic.gov.au/for-community/environmental-information/land-groundwater-pollution/priority-sites-register',
  gaic: 'https://www.sro.vic.gov.au/growth-areas-infrastructure-contribution',
};
