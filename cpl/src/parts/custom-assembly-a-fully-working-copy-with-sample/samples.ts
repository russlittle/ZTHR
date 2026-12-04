/**
 * Sample people and essays for the UAT. Every name, id, employer and place here is fictional and marked sample.
 */
import type { Evaluator } from '../custom-assembly-office-of-prior-learning-staff-m/index.ts';

export interface Student {
  readonly id: string;
  readonly name: string;
  readonly universityId: string;
  readonly email: string;
  readonly employer: string;
  readonly city: string;
  /** A student group for fairness reporting (sample). */
  readonly group: string;
  /** Transfer credit already on the record, toward the advanced standing limit. */
  readonly transferCredits: number;
}

export const SAMPLE_EVALUATORS: readonly Evaluator[] = [
  { id: 'ev-kim', name: 'Dr. A. Kim (sample)', email: 'a.kim@sample.edu', disciplines: ['business', 'public affairs'], qualifiedLevel: 'advanced', trained: true, conflicts: [] },
  { id: 'ev-reyes', name: 'Dr. Alan Reyes (sample)', email: 'a.reyes@sample.edu', disciplines: ['business', 'computer science'], qualifiedLevel: 'advanced', trained: true, conflicts: ['st-01'] },
  { id: 'ev-grant', name: 'Prof. L. Grant (sample)', email: 'l.grant@sample.edu', disciplines: ['public affairs', 'human services'], qualifiedLevel: 'advanced', trained: true, conflicts: [] },
  { id: 'ev-osei', name: 'Dr. K. Osei (sample)', email: 'k.osei@sample.edu', disciplines: ['education'], qualifiedLevel: 'advanced', trained: true, conflicts: [] },
  { id: 'ev-patel', name: 'Prof. R. Patel (sample)', email: 'r.patel@sample.edu', disciplines: ['business'], qualifiedLevel: 'introductory', trained: true, conflicts: [] },
  { id: 'ev-novak', name: 'Dr. J. Novak (sample)', email: 'j.novak@sample.edu', disciplines: ['education', 'business'], qualifiedLevel: 'advanced', trained: false, conflicts: [] },
];

const FIRST = ['Maria', 'James', 'Aisha', 'Wei', 'Carmen', 'Darnell', 'Priya', 'Tomas', 'Grace', 'Omar', 'Lena', 'Marcus', 'Sofia', 'Andre', 'Hannah', 'Kofi', 'Rosa', 'Ethan', 'Nadia', 'Victor', 'Imani', 'Lucas', 'Mei', 'Jorge', 'Fatima', 'Owen', 'Leila', 'Samuel', 'Ana', 'Malik', 'Yuki', 'Beatriz', 'Devon', 'Elena', 'Rahul', 'Tanya'];
const LAST = ['Lopez', 'Whitaker', 'Bello', 'Zhang', 'Ortiz', 'Hayes', 'Raman', 'Kowalski', 'Mensah', 'Haddad', 'Fischer', 'Brooks', 'Rossi', 'Dubois', 'Nguyen', 'Asante', 'Morales', 'Clarke', 'Petrova', 'Santos', 'Okafor', 'Silva', 'Chen', 'Ramirez', 'Khan', 'Murphy', 'Farah', 'Adeyemi', 'Costa', 'Jenkins', 'Tanaka', 'Almeida', 'Reid', 'Ivanova', 'Gupta', 'Wright'];
const EMPLOYERS = ['Greene County Services', 'Riverside Health Partners', 'Northway Logistics', 'Lakeview Childcare Center', 'Hudson Valley Food Bank', 'Mohawk Emergency Services'];
const CITIES = ['Saratoga Springs', 'Albany', 'Rochester', 'Buffalo', 'Syracuse', 'Utica'];
const GROUPS = ['first-generation', 'veteran', 'returning adult', 'parenting', 'first-generation', 'returning adult'];

export function sampleStudents(n = 36): Student[] {
  return Array.from({ length: n }, (_, i) => {
    const name = `${FIRST[i % FIRST.length]} ${LAST[i % LAST.length]}`;
    return { id: `st-${String(i + 1).padStart(2, '0')}`, name, universityId: `A00${String(123456 + i * 7919).slice(-6)}`, email: `${name.toLowerCase().replace(/\s+/g, '.')}@student.sample.edu`, employer: EMPLOYERS[i % EMPLOYERS.length]!, city: CITIES[i % CITIES.length]!, group: GROUPS[i % GROUPS.length]!, transferCredits: 30 + (i % 4) * 15 };
  });
}

/** Essay paragraphs per theme: experience, then learning; {employer}, {city} and {name} filled in. */
const THEMES: Record<string, { program: string; courses: string[]; title: string; paras: string[] }> = {
  it: {
    program: 'bme',
    courses: ['BUSN 3122', 'MGMT 4030', 'HRMS 4015'],
    title: 'Management Information Systems',
    paras: [
      'My name is {name}. For six years I have run the help desk at {employer}, a 400-person county agency in {city}.',
      'I learned to diagnose network and account problems by isolating one layer at a time, starting with the physical connection and working up to the application, so I can find the root cause instead of guessing.',
      'I chose between keeping the old mail server and moving to a hosted service by comparing cost, risk and staff time over three years, and I explained the trade-off to our director.',
      'I managed the project: I planned the cutover with a schedule and milestones, tested it with a pilot group of twelve people, and kept stakeholders informed each week; we moved 400 mailboxes over one weekend.',
      'I wrote the triage guide our new technicians now follow, and I trained 30 staff in two workshops; I measure whether the training worked by tracking repeat tickets and asking for feedback.',
      'I keep a record of every outage and what caused it, and I use that data to set priorities for what to fix first.',
      'We moved offices twice during that time, and I was promoted to lead technician in 2023.',
    ],
  },
  ece: {
    program: 'edst',
    courses: ['ECET 3035', 'HUDV 1005'],
    title: 'Early Childhood Curriculum',
    paras: [
      'I am {name}, and for nine years I have worked as a lead teacher at {employer} in {city}.',
      'I design the curriculum and the classroom environment for preschoolers: play-based activities that fit each stage of child development, and I can explain why a lesson for three-year-olds looks different from one for five-year-olds, using what I learned about Piaget and Vygotsky.',
      'I observe children every day and document their learning in portfolios, which I share with each family at conferences so parents are partners in what comes next.',
      'I learned to adapt activities for children with special needs, and to recognise the signs that a child may need a developmental screening, so I know when to refer a family for support.',
      'I have also served on the parent committee and organized the spring fair for many years.',
    ],
  },
  em: {
    program: 'paff',
    courses: ['EMGT 2005', 'EMGT 3015'],
    title: 'Emergency Management',
    paras: [
      'My name is {name}. I have worked for twelve years at {employer} in {city}, first as a dispatcher and now as a coordinator.',
      'I learned the concepts and theories of emergency management and public policy, and to assess hazards and community risk by mapping who is most vulnerable during floods and ice storms, and I use that to decide where shelters go.',
      'I apply technical knowledge of emergency communications: I write our county emergency plans and I run tabletop exercises and drills twice a year, then lead the after-action review so the lessons go into the next plan.',
      'During the 2024 flood I worked inside the incident command system and coordinated five agencies, and I learned why a single chain of command matters when information is changing fast.',
      'I also serve on the board of a volunteer fire company, where I helped rewrite the bylaws and read our financial statements before each audit.',
    ],
  },
  npf: {
    program: 'bme',
    courses: ['MGMT 3025', 'HRMS 4015'],
    title: 'Leadership',
    paras: [
      'I am {name}, development director at {employer} in {city} for the past seven years.',
      'I lead a team of six; I learned to communicate clear, professional messages to stakeholders and to address what each group needs.',
      'I learned to analyze individual and group behavior in the workplace and apply concepts of leadership when the organization went through change.',
      'I write grant proposals to foundations and the state, and I report results to funders and to our board each quarter.',
      'I learned how board governance and fiduciary duty work by staffing our board committees and helping draft the gift acceptance policy.',
      'Before this job I worked in retail for several years.',
    ],
  },
  mixed: {
    program: 'bme',
    courses: ['BUSN 3122', 'MGMT 4030'],
    title: 'Information Systems Management',
    paras: [
      'My name is {name}. For four years I worked nights at {employer} in {city} running the operations desk.',
      'For three years I worked the night shift, and I learned to plan staffing by measuring ticket data and setting priorities.',
      'For two years I ran the vendor contracts, and I learned to compare cost and risk before renewing.',
      'Since 2022 I have worked with the team on every migration, and I learned to test changes with a pilot first.',
      'I was responsible for the schedule for a year, and I learned to set milestones the team could keep.',
      'For a year I worked with our auditors, and I learned to keep a record of every change so the data could show why it was made.',
    ],
  },
};

export const THEME_KEYS = Object.keys(THEMES);

export function sampleEssay(theme: string, s: Student): { program: string; courses: string[]; title: string; text: string } {
  const t = THEMES[theme] ?? THEMES['it']!;
  const fill = (p: string) => p.replaceAll('{name}', s.name).replaceAll('{employer}', s.employer).replaceAll('{city}', s.city);
  return { program: t.program, courses: [...t.courses], title: t.title, text: t.paras.map(fill).join('\n\n') };
}

export const PROVIDER_AGREEMENTS = [
  { provider: 'Google (Vertex AI), sample seat', agreement: 'FERPA school-official agreement (sample, on file)', noTraining: true, deleteOnRequest: true },
  { provider: 'Anthropic, sample seat', agreement: 'FERPA school-official agreement (sample, on file)', noTraining: true, deleteOnRequest: true },
  { provider: 'Meta Llama via Azure AI, sample seat', agreement: 'FERPA school-official agreement (sample, on file)', noTraining: true, deleteOnRequest: true },
] as const;
