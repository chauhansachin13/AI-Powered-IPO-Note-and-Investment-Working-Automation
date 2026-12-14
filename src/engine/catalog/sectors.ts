// A general vocabulary of industry sectors, grouped the way Indian exchanges group listed
// companies (macro-economic sector, sector, industry). It is used to match the industry an offer
// document describes to the industry names of the bank's exposure book, which uses its own names:
// both are read against the same sectors. The words are the usual names of each sector's
// industries and products; none is taken from one issuer.

export interface Sector {
  id: string;
  name: string;
  words: RegExp;
}

const w = (body: string) => new RegExp(`\\b(?:${body})\\b`, 'gi');

export const SECTORS: Sector[] = [
  { id: 'defence', name: 'Aerospace and defence', words: w('defen[cs]e (?:equipment|systems|electronics|products)|aerospace (?:equipment|components|parts|systems)|defen[cs]e|aerospace|military|armed forces|avionics|ammunition|missiles?|naval|warships?|shipbuilding') },
  {
    id: 'financial',
    name: 'Financial services',
    words: w(
      'banks?|banking|nbfcs?|non[- ]banking financ\\w*|lending|lenders?|loans?|fintech|financial services|finance compan(?:y|ies)|housing finance|microfinance|insurance|insurers?|reinsurance|asset management|assets under management|asset managers?|mutual funds?|wealth management|broking|brokerage|stock brokers?|depositor(?:y|ies)|stock exchanges?|alternative investments?|alternatives? (?:platforms?|assets?|investments?|funds?)|digital payments?|payment (?:solutions|services|aggregators?|gateways?)',
    ),
  },
  { id: 'it', name: 'Information technology', words: w('software|saas|it services|it[- ]enabled services|ites|information technology|cloud (?:services|computing|platforms?)|data cent(?:er|re)s?|digital transformation|it consulting|cyber ?security|bpo|business process (?:outsourcing|management)') },
  { id: 'healthcare', name: 'Healthcare', words: w('pharma|pharmaceuticals?|drugs?|active pharmaceutical ingredients?|hospitals?|healthcare|health care|diagnostics?|pathology|medical devices?|medical equipment|clinical research|cdmo|contract research|nutraceuticals?|vaccines?|biotech\\w*') },
  {
    id: 'capitalGoods',
    name: 'Capital goods',
    words: w(
      'capital goods|engineering|machinery|machines|machine tools|industrial (?:equipment|machinery|products|automation|components)|equipment manufactur\\w*|forg(?:ing|ings|ed components)|castings?|precision (?:components|parts|engineering)|bearings|pumps|valves|compressors|electrical equipment|transformers?|switchgears?|cables|electric motors|motors|material handling|cranes|hoists|conveyors?|rail(?:way)? (?:systems?|wagons?|equipment|components|products)|rolling stock|heavy electricals?|boilers|turbines|gears?|hydraulics?',
    ),
  },
  {
    id: 'consumer',
    name: 'Consumer products',
    words: w(
      'fmcg|fast[- ]moving consumer goods|consumer (?:goods|products|durables?|staples|appliances?|electricals?|electronics|hygiene)|(?:home|household|kitchen) appliances?|appliances?|personal care|beauty|cosmetics?|toiletries|hygiene products|diapers?|sanitary (?:napkins|pads)|packaged foods?|food products|snacks|biscuits|confectionery|beverages?|dairy|edible oils?|spices|footwear|apparel|jewell?ery|furniture|mattresses|white goods|air conditioners?|televisions?|mobile phones?|smartphones?|kitchenware|cookware|stationery|toys',
    ),
  },
  { id: 'consumerServices', name: 'Consumer services', words: w('food ?services?|catering|restaurants?|quick service restaurants?|qsr|hotels?|hospitality|resorts?|travel|tourism|e-?commerce|online marketplaces?|retail (?:chains?|stores?|outlets?)|retailers?|supermarkets?|entertainment|multiplex(?:es)?|education|edtech|wellness|salons?') },
  { id: 'chemicals', name: 'Chemicals', words: w('chemicals?|agrochemicals?|agro[- ]chemicals?|petrochemicals?|fertili[sz]ers?|crop protection|pesticides?|insecticides?|herbicides?|fungicides?|dyes|pigments|polymers?|resins?|paints?|coatings|adhesives|explosives|industrial gases|plastics?') },
  { id: 'agriculture', name: 'Agricultural products', words: w('seeds?|agri(?:culture|cultural)? (?:products|commodities|inputs)|agribusiness|horticulture|aquaculture|poultry|animal feed|cattle feed|plantations?|sugar') },
  { id: 'auto', name: 'Automobiles and auto components', words: w('automobiles?|automotive|auto(?:mobile)? (?:components?|parts|ancillar\\w+)|vehicles?|two[- ]wheelers?|tractors?|tyres?|tires?|electric vehicles?') },
  { id: 'construction', name: 'Construction and real estate', words: w('construction|infrastructure|epc|engineering,? procurement and construction|real estate|realty|housing projects|roads and highways|highways|bridges|cement|building materials|tiles|sanitaryware') },
  { id: 'power', name: 'Power', words: w('power (?:generation|transmission|distribution|utilit\\w+|producers?)|electricity|renewable energy|renewables|solar|wind (?:energy|power)|hydro ?power|hydroelectric|green hydrogen|energy storage') },
  { id: 'oilGas', name: 'Oil and gas', words: w('oil and gas|crude oil|natural gas|refiner(?:y|ies)|refining|petroleum|lpg|cng|city gas') },
  { id: 'metalsMining', name: 'Metals and mining', words: w('mining|mines|minerals?|coal|lignite|iron ore|steel|stainless steel|alumin(?:i)?um|copper|zinc|ferro[- ]alloys?|non[- ]ferrous|metals and mining|base metals|precious metals|seamless tubes?|steel (?:tubes?|pipes?)') },
  { id: 'packaging', name: 'Packaging', words: w('packaging|containers?|closures|cans|bottles|corrugated (?:boxes|packaging)|(?:plastic|packaging|flexible|bopp|bopet|polyester|polypropylene|polyethylene|pet) films?') },
  { id: 'textiles', name: 'Textiles', words: w('textiles?|yarns?|fabrics?|spinning|weaving|denim|technical textiles') },
  { id: 'logistics', name: 'Logistics and transport', words: w('logistics|freight|shipping|courier|express delivery|warehousing|supply chain services|ports?|airlines?|aviation services') },
  { id: 'telecom', name: 'Telecommunication', words: w('telecom(?:munications?)?|telecom towers?|broadband|wireless') },
  { id: 'media', name: 'Media and entertainment', words: w('media|broadcasting|television channels|feature films?|films? (?:production|distribution|studios?)|motion pictures?|movies|cinemas?|music|publishing|advertising|digital content') },
];

export interface SectorHit {
  sector: Sector;
  /** where in the text the sector is first named */
  index: number;
  /** the words that name it, as written, in the order they appear */
  words: string[];
}

/**
 * A head word so general that the sector word before it names the thing: "aerospace engineering" is
 * aerospace, "software engineering services" is software. ("Construction equipment" is capital
 * goods, as equipment makers are; defence and aerospace equipment are named as such in the defence
 * sector's own words.)
 */
const GENERIC_HEAD = /^engineering$/i;

/**
 * The sectors a text names, in the order it first names them, and apart from them the sectors whose
 * words only qualify another sector's word. "&" counts as "and". A sector word right before another
 * sector's word only qualifies it, as the last word of a compound names the thing ("banking
 * software" is software, "textile machinery" is machinery); before a generic head word it is the
 * head word that only qualifies.
 */
export function sectorMentions(text: string): { main: SectorHit[]; minor: SectorHit[] } {
  const t = text.replace(/&/g, ' and ').replace(/\s+/g, ' ');
  const all = SECTORS.flatMap((sector) => [...t.matchAll(sector.words)].map((m) => ({ sector, at: m.index ?? 0, end: (m.index ?? 0) + m[0].length, word: m[0] })));
  type M = (typeof all)[number];
  const adjacent = (m: M, n: M) => n.sector !== m.sector && n.at >= m.end && /^[\s-]{0,3}$/.test(t.slice(m.end, n.at));
  const isMinor = (m: M) => all.some((n) => adjacent(m, n) && !GENERIC_HEAD.test(n.word)) || (GENERIC_HEAD.test(m.word) && all.some((n) => adjacent(n, m)));
  const hits = (ms: M[]): SectorHit[] => {
    const out: SectorHit[] = [];
    for (const sector of SECTORS) {
      const of = ms.filter((m) => m.sector === sector).sort((a, b) => a.at - b.at);
      if (of.length) out.push({ sector, index: of[0].at, words: [...new Set(of.map((m) => m.word))] });
    }
    // at the same place, the longer name is the more specific one ("engineering, procurement and construction")
    return out.sort((a, b) => a.index - b.index || b.words[0].length - a.words[0].length);
  };
  const main = hits(all.filter((m) => !isMinor(m)));
  const mainIds = new Set(main.map((h) => h.sector.id));
  return { main, minor: hits(all.filter((m) => isMinor(m) && !mainIds.has(m.sector.id))) };
}

/** The sectors a text names, leaving out those whose words only qualify another sector's (sectorMentions). */
export function sectorsIn(text: string): SectorHit[] {
  return sectorMentions(text).main;
}
