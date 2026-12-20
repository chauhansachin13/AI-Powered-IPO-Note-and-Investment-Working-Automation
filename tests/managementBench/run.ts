// npx tsx tests/managementBench/run.ts [fresh] [--detail]   (needs the parsed prospectuses in .cache/rhpparsed)
// Directors and underwriting of nine real prospectuses the reader was not built on. The key was read
// by hand from the PDFs with another PDF tool, after the reader was frozen in a commit.
// name | designation | DIN | age
import fs from 'node:fs';
import { readDirectors, readUnderwriting, statedBoardSize } from '../../src/engine/extract/management';

const KEY: Record<string, { board: string[]; underwriters?: [string, number][] }> = {
  atomberg: { board: ['Manoj Kumar Meena|Managing Director and Chairman|05242681|38', 'Sibabrata Das|Chief Executive Officer and Executive Director|05304233|36', 'Abhay Kumar Pandey|Non-Executive and Nominee Director|01650845|55', 'Subhasis Chaudhuri|Independent Director|03042120|63', 'Suman Gopalan|Independent Director|08451845|51', 'Anand Kantilal Vora|Independent Director|11152136|62'] },
  eaaa: { board: ['Rashesh Chandrakant Shah|Executive Chairman and Whole-Time Director|00008322|63', 'Priyadeep Chopra|Non-Executive Non-Independent Director|00079353|49', 'Ananya Suneja|Non-Executive Non-Independent Director|07297081|53', 'Sunil Nawal Phatarphekar|Non-Executive Independent Director|00005164|63', 'Neeta Mukerji|Non-Executive Independent Director|00056010|61', 'Sampa Bhasin|Non-Executive Independent Director|10808159|61', 'Sunil Kakar|Non-Executive Independent Director|03055561|69', 'Balagopal Chandrasekhar|Non-Executive Independent Director|00430938|74'] },
  foodlink: { board: ['Sanjay Manohar Vazirani|Chairman and Managing Director|00090798|60', 'Priya Gogte|Whole-time Director|05353243|49', 'Kenneth Serrao|Non-Executive Nominee Director|03568101|50', 'Dhananjay Mungale|Independent Director|00007563|73', 'Farhat Jamal|Independent Director|01875688|68', 'Shalu Bhandari|Independent Director|00012556|47'] },
  lalbaba: { board: ['Kishan Dhanuka|Chairman and Managing Director|00569035|58', 'Amit Dhanuka|Whole-Time Director|01299225|51', 'Nikunj Dhanuka|Whole-Time Director|07452730|34', 'Nishit Dhanuka|Whole-Time Director|07937765|33', 'Anil Kumar Chaudhary|Independent Director|03256818|65', 'Dharmendra Singh Gangwar|Independent Director|08299862|63', 'Sanjay Khare|Independent Director|07419676|62', 'Sucharita Basu De|Independent Director|06921540|51'] },
  mahacoal: { board: ['Uday Anantrao Kaole|Chairman cum Managing Director|09715213|59', 'Nirmal Kumar Singh|Director (Finance) and Chief Financial Officer|11993728|57', 'Rekha Pandey|Director (HR)|12018738|54', 'Sanjay Kumar Jha|Director (Technical)|10637206|59', 'Sanjeev Kumar Kassi|Part-time Director|07721514|56', 'Mukesh Choudhary|Part-time Director|07532479|55'] },
  matangi: { board: ['Mohit Gupta|Chairman and Managing Director|00103720|53', 'Radhika Gupta|Joint Managing Director|00284631|48', 'Manju Gupta|Executive Director|00124974|74', 'Sanjeev Bhatia|Independent Director|10819388|63', 'Ajit Kumar Upadhyay|Independent Director|11103211|37', 'Sunil Kumar Singh|Independent Director|11119400|59'] },
  maxwell: { board: ['Rajkumar Chaudhary|Chairman & Managing Director|02310254|51', 'Vinubhai Kanjibhai Chavda|Whole-Time Director|07146551|45', 'Ria Rajkumar Chaudhary|Non-Executive Director|10986792|24', 'Hitenkumar Jayantilal Prajapati|Independent Director|10002315|44', 'Puja Kasera|Independent Director|09327558|43'], underwriters: [['JDA Capital Services Limited (Formerly Known as Beeline Broking Limited)', 3648000]] },
  swara: { board: ['Alok Birla|Chairman and Managing Director|00232079|63', 'Sangita Birla|Non-Executive Director|03130509|63', 'Supam Maheshwari|Non-Executive Director|01730685|53', 'Gautam Sharma|Non-Executive Director|08776136|49', 'Rajeev Kumar Jain|Independent Director|06968521|65', 'Ashwini Nagpal|Independent Director|11532268|59', 'Neeraj Sagar|Independent Director|09475452|55', 'Akhoury Winnie Shekhar|Independent Director|10155215|39'] },
  watrana: { board: ['Sanjeev Kumar Watrana|Managing Director|00469329|52', 'Rajeev Kumar Watrana|Whole-Time Director|00469243|50', 'Neha Watrana|Non-Executive Director|10783673|45', 'Amit Bansal|Independent Director|03076661|46', 'Rajesh Kumar Sharma|Independent Director|07271431|50'], underwriters: [['Oneview Corporate Advisors Private Limited', 4902000]] },
};
/**
 * A second round: six prospectuses downloaded from the exchange's archive after the reader was
 * changed for the first nine (the first six by name of twelve asked for, picked before any was opened).
 */
const FRESH: typeof KEY = {
  ANTHEM: { board: ['Ajay Bhardwaj|Chairman, Managing Director and Chief Executive Officer|00333704|64', 'Ganesh Sambasivam|Whole-time Director|01469963|59', 'K Ravindra Chandrappa|Whole-time Director|01580534|58', 'Satish Chander Subbanna|Non-Executive Nominee Director|02849420|50', 'Ramesh Ramadurai|Non-Executive Independent Director|07109252|63', 'Ravikant Uppal|Non-Executive Independent Director|00025970|73', 'Subramanian Madhavan|Non-Executive Independent Director|06451889|68', 'Shubha Kulkarni|Non-Executive Independent Director|03551350|58'] },
  GROWW: { board: ['Gaurang Shah|Chairman and Independent Director|00016660|64', 'Lalit Keshre|Whole-Time Director and Chief Executive Officer|02483558|44', 'Harsh Jain|Whole-Time Director and Chief Operating Officer|05321547|43', 'Ishan Bansal|Whole-Time Director and Chief Financial Officer|06538822|37', 'Neeraj Singh|Whole-Time Director and Chief Technology Officer|07701992|42', 'Ashish Agrawal|Nominee Director (nominee of Peak XV Partners Investments VI-1)|03295209|36', 'Neetu Kashiramka|Independent Director|01741624|51', 'Ankit Nagori|Independent Director|06672135|40', 'Neeru Chaudhry|Independent Director|10122336|45'] },
  HDBFS: { board: ['Arijit Basu|Part-Time Non-Executive Chairman and Independent Director|06907779|64', 'Dr. Amla Ashim Samanta|Independent Director|00758883|70', 'A.K. Viswanathan|Independent Director|08518003|67', 'Arundhati Mech|Independent Director|09177619|65', 'Jayesh Chakravarthi|Independent Director|08345495|64', 'Jayant Purushottam Gokhale|Independent Director|00190075|68', 'Bhaskar Sharma|Independent Director|02871367|61', 'Jimmy Minocher Tata|Non-Executive Director (Non- Independent)|06888364|58', 'Ramesh Ganesan|Managing Director and Chief Executive Officer|05291597|55'] },
  LENSKART: { board: ['Peyush Bansal|Chairman, Managing Director and Chief Executive Officer|02070081|41', 'Neha Bansal|Executive Director|02057007|43', 'Amit Chaudhary|Executive Director|08908841|39', 'Ashish Kashyap|Independent Director|00677965|52', 'Bijou Kurien|Independent Director|01802995|66', 'Jayesh Tulsidas Merchant|Independent Director|00555052|67', 'Sayali Karanjkar|Independent Director|07312305|45', 'Anant Gupta|Nominee Director (Non-Executive)|06946611|45'] },
  LGEINDIA: { board: ['Hong Ju Jeon|Managing Director|10041232|55', 'Dongmyung Seo|Whole-time Director and Chief Financial Officer|09481866|56', 'Daehyun Song|Chairman and Non-executive Director|10835809|66', 'Promila Bhardwaj|Independent Director|06428534|70', 'Ramesh Ramachandran Nair|Independent Director|02528707|56', 'Santosh Kumar Mohanty|Independent Director|06690879|64'] },
  MEESHO: { board: ['Vidit Aatrey|Chairman, Managing Director and Chief Executive Officer|07248661|35', 'Sanjeev Kumar|Whole-time Director and Chief Technology Officer|07248672|36', 'Mohit Bhatnagar|Non-Executive Non-Independent Director (nominee of Peak XV Partners Investments V)|00381741|56', 'Mukul Arora|Non-Executive Non-Independent Director (nominee of Elevation Capital V Limited)|01099294|41', 'Rohit Bhagat|Independent Director|02968574|61', 'Hari Shanker Bhartia|Independent Director|00010499|68', 'Surojit Chatterjee|Independent Director|07439364|51', 'Kimsuka Narasimhan|Independent Director|02102783|61'] },
};
const SET = process.argv.includes('fresh') ? FRESH : KEY;
const n = (s: string | null | undefined) => (s ?? '').replace(/^(?:mr|mrs|ms|dr)\.?\s+/i, '').toLowerCase().replace(/[^a-z0-9&]/g, '');
const t = { cells: 0, right: 0, wrong: 0, blank: 0, people: 0, whole: 0, extra: 0 };
const uw = { right: 0, n: 0 };
for (const [name, k] of Object.entries(SET)) {
  const P = JSON.parse(fs.readFileSync(`.cache/rhpparsed/${name}.json`, 'utf8'));
  const got = readDirectors(P);
  let right = 0;
  const bad: string[] = [];
  for (const row of k.board) {
    const [nm, role, din, age] = row.split('|');
    const g = got.find((d) => d.din === din) ?? got.find((d) => n(d.name) === n(nm));
    const marks: [string, unknown, boolean][] = [['name', g?.name, n(g?.name) === n(nm)], ['designation', g?.designation, n(g?.designation) === n(role)], ['DIN', g?.din, g?.din === din], ['age', g?.age, g?.age === +age], ['profile', g?.profile?.slice(0, 60), !!g?.profile && n(g.profile).startsWith(n(nm)) && g.profile.length > 100]];
    t.people++;
    if (marks.every((m) => m[2])) t.whole++;
    for (const [what, v, ok] of marks) {
      t.cells++;
      if (ok) { t.right++; right++; } else { if (v === undefined || v === null || v === '') t.blank++; else t.wrong++; bad.push(`${nm}: ${what} got ${v ?? '-'}`); }
    }
  }
  const extra = got.filter((d) => !k.board.some((r) => r.split('|')[2] === d.din)).length;
  t.extra += extra;
  const u = readUnderwriting(P);
  uw.n++;
  const uok = !!u?.says && JSON.stringify(u.rows.map((r) => [n(r.name), r.shares])) === JSON.stringify((k.underwriters ?? []).map(([a, b]) => [n(a), b]));
  if (uok) uw.right++;
  const size = statedBoardSize(P);
  console.log(`${name.padEnd(10)} ${right}/${k.board.length * 5}  directors read ${got.length} of ${k.board.length}${extra ? `, ${extra} not on the board` : ''}; document states ${size ?? '-'}${size !== null && size !== got.filter((d) => !/emeritus/i.test(d.designation)).length ? ' -> flagged for a person' : ''}; underwriting ${uok ? 'right' : `wrong: ${JSON.stringify(u && { rows: u.rows.map((r) => [r.name, r.shares]), says: u.says?.slice(0, 80) })}`}`);
  if (process.argv.includes('--detail')) for (const b of bad) console.log('    ' + b);
}
console.log(`TOTAL values right ${t.right}/${t.cells} (${((100 * t.right) / t.cells).toFixed(1)}%)  wrong ${t.wrong}  blank ${t.blank}  people complete ${t.whole}/${t.people}  extra ${t.extra}  underwriting ${uw.right}/${uw.n}`);
