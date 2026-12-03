import { allRoleOptions } from './role-catalog.js';

const collator = new Intl.Collator('ru', { sensitivity: 'base', numeric: true });

const explicitAliases = {
  'Frontend-разработчик': [
    'Frontend', 'Front-end', 'Front-end Developer', 'Front-end Engineer', 'Frontend Engineer', 'Frontend Dev',
    'Фронтенд', 'Фронтэнд', 'Фронт-энд', 'Фронтенд-разработчик', 'Фронтэнд-разработчик', 'Разработчик фронтенда',
  ],
  'Backend-разработчик': [
    'Backend', 'Back-end', 'Back-end Developer', 'Back-end Engineer', 'Backend Engineer', 'Backend Dev',
    'Бэкенд', 'Бекенд', 'Бэкэнд', 'Бэк-энд', 'Бэкенд-разработчик', 'Бекенд-разработчик', 'Разработчик бэкенда',
  ],
  'Fullstack-разработчик': [
    'Fullstack', 'Full-stack', 'Full-stack Developer', 'Full-stack Engineer', 'Fullstack Engineer',
    'Фулстек', 'Фуллстек', 'Фулстэк', 'Фулстек-разработчик', 'Фуллстек-разработчик',
  ],
  'HTML-верстальщик': ['Верстальщик', 'Вёрстка', 'HTML Developer', 'HTML CSS Developer'],
  'C# / .NET-разработчик': ['C# Developer', '.NET Developer', 'C Sharp Developer', 'C#-разработчик', '.NET-разработчик'],
  'Node.js-разработчик': ['NodeJS Developer', 'Node JS Developer', 'NodeJS-разработчик', 'Node JS-разработчик'],
  'Разработчик API': ['API Developer', 'API-разработчик'],
  'Разработчик игр': ['Game Developer', 'Геймдев-разработчик'],
  'Геймдизайнер': ['Game Designer', 'Гейм-дизайнер'],
  'Технический художник': ['Technical Artist'],
  'Графический программист': ['Graphics Programmer'],
  'Разработчик AR/VR': ['AR VR Developer', 'VR AR Developer'],
  'Embedded-разработчик': ['Embedded', 'Embedded Software Engineer', 'Разработчик встраиваемого ПО'],
  'Разработчик прошивок': ['Firmware Developer', 'Firmware Engineer'],
  'Авиационный инженер': ['Aviation Engineer', 'Aeronautical Engineer', 'Аэроинженер'],
  'Инженер-робототехник': ['Робототехник', 'Robotics Engineer'],
  'Инженер-мехатроник': ['Мехатроник', 'Mechatronics Engineer'],
  'DevOps-инженер': ['DevOps', 'Девопс', 'Девопс-инженер', 'Инженер DevOps'],
  'SRE-инженер': ['SRE', 'Site Reliability Engineer', 'Инженер SRE'],
  'Platform Engineer': ['Инженер платформы', 'Платформенный инженер'],
  'Облачный инженер': ['Cloud Engineer'],
  'Облачный архитектор': ['Cloud Architect'],
  'Системный администратор': ['System Administrator', 'Sysadmin', 'Сисадмин'],
  'Администратор баз данных (DBA)': ['Database Administrator', 'Администратор БД'],
  'Data Engineer': ['Инженер данных', 'Дата-инженер', 'Инженер по данным'],
  'Аналитик данных (Data Analyst)': ['Дата-аналитик', 'Data Analytics Specialist'],
  'Продуктовый аналитик': ['Product Analyst', 'Product Analytics Specialist'],
  'Веб-аналитик': ['Web Analyst', 'Web Analytics Specialist'],
  'Маркетинговый аналитик': ['Marketing Analyst'],
  'Финансовый аналитик': ['Financial Analyst'],
  'BI-аналитик': ['BI Analyst', 'Business Intelligence Analyst'],
  'BI-разработчик': ['BI Developer', 'Business Intelligence Developer'],
  'Analytics Engineer': ['Инженер аналитики', 'Инженер аналитических данных'],
  'Архитектор данных': ['Data Architect'],
  'Инженер качества данных': ['Data Quality Engineer'],
  'ML-инженер': ['ML', 'Machine Learning Engineer', 'Инженер машинного обучения', 'Инженер по машинному обучению'],
  'Data Scientist': ['Дата-сайентист', 'Датасаентист', 'Специалист по науке о данных'],
  'AI-инженер': ['AI', 'Инженер ИИ', 'Инженер по искусственному интеллекту'],
  'Инженер MLOps': ['MLOps'],
  'Инженер компьютерного зрения (CV)': ['Computer Vision', 'Computer Vision Engineer', 'CV Engineer', 'CV-инженер'],
  'Инженер рекомендательных систем': ['Recommender Systems Engineer', 'Recommendation Systems Engineer'],
  'Ручной тестировщик (Manual QA)': ['Manual Tester', 'Manual QA Engineer', 'QA Manual', 'Ручное тестирование'],
  'Инженер по автоматизации тестирования (QA Automation)': ['QA Automation Engineer', 'Automation QA', 'Automation Tester'],
  'Продуктовый дизайнер': ['Product Designer'],
  'UX-дизайнер': ['UX', 'UX Designer', 'Дизайнер UX'],
  'UI-дизайнер': ['UI', 'UI Designer', 'Дизайнер UI'],
  'UX/UI-дизайнер': ['UI/UX', 'UX/UI', 'UI/UX-дизайнер', 'UI/UX Designer', 'UX/UI Designer', 'Дизайнер UI/UX', 'Дизайнер UX/UI'],
  'UX-исследователь': ['UX Researcher', 'Исследователь UX'],
  'Графический дизайнер': ['Graphic Designer'],
  'Веб-дизайнер': ['Web Designer'],
  'Моушн-дизайнер': ['Motion Designer', 'Motion Graphics Designer'],
  'Арт-директор': ['Art Director'],
  'Менеджер продукта (Product Manager)': ['Продакт-менеджер', 'Продакт'],
  'Руководитель проекта (Project Manager)': ['Менеджер проекта', 'Менеджер проектов', 'Проджект-менеджер'],
  'Тимлид (Team Lead)': ['Тим-лид'],
  'Техлид (Tech Lead)': ['Тех-лид', 'Technical Lead'],
  'Scrum-мастер': ['Scrum Master'],
  'Бизнес-аналитик': ['Business Analyst'],
  'Системный аналитик': ['System Analyst', 'Systems Analyst'],
  'Аналитик требований': ['Requirements Analyst'],
  'Технический писатель': ['Technical Writer'],
  'Продуктовый маркетолог': ['Product Marketer', 'Product Marketing Manager'],
};

// Keep general titles available when students use them without collapsing specialist catalog roles.
const additionalAliases = {
  'Разработчик': ['Developer', 'Software Developer', 'Программист', 'Programmer', 'Разработчик ПО'],
  'Тестировщик': ['Tester', 'Software Tester', 'QA', 'QA Engineer', 'QA-инженер', 'Quality Assurance Engineer'],
};

export function normalizeRoleText(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').toLowerCase().replaceAll('ё', 'е')
    .replace(/\p{Script=Latin}\p{M}*/gu, letters => letters.normalize('NFD').replace(/\p{M}/gu, ''))
    .replace(/\.(?![a-z\d])/g, ' ')
    .replace(/[^\p{L}\p{N}+#.]+/gu, ' ')
    .trim();
}

function parentheticalParts(label) {
  const match = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(label);
  return match ? [match[1], match[2]] : [];
}

function technicalAliases(label) {
  const latinTitle = '([a-zA-Z\\d][a-zA-Z\\d+#. /-]*)';
  const suffix = new RegExp('^' + latinTitle + '-(разработчик|инженер)$', 'i').exec(label);
  if (suffix) {
    const title = suffix[2].toLowerCase();
    return [suffix[1] + (title === 'инженер' ? ' Engineer' : ' Developer'), title + ' ' + suffix[1]];
  }
  const prefix = new RegExp('^(Разработчик|Инженер) ' + latinTitle + '$', 'i').exec(label);
  if (prefix) return [prefix[2] + (prefix[1].toLowerCase() === 'инженер' ? ' Engineer' : ' Developer')];
  return [];
}

function makeOption(label, aliases) {
  const key = normalizeRoleText(label);
  const terms = new Set([key, ...aliases.map(normalizeRoleText)].filter(Boolean));
  const literalTerms = new Set([label, ...aliases].map(normalizeLiteralRole).filter(Boolean));
  return { key, label, terms: [...terms], literalTerms };
}

const catalogOptions = allRoleOptions.map(label => makeOption(label, [
  ...parentheticalParts(label), ...technicalAliases(label), ...(explicitAliases[label] || []),
]));
const generalOptions = Object.entries(additionalAliases).map(([label, aliases]) => makeOption(label, aliases));
const knownOptions = [...catalogOptions, ...generalOptions];
const canonical = new Map(knownOptions.map(option => [option.key, option]));
const aliases = new Map();
for (const option of knownOptions) {
  for (const term of option.terms) {
    if (!aliases.has(term)) aliases.set(term, option);
    else if (aliases.get(term) !== option) aliases.set(term, null);
  }
}

function knownRole(value, key) {
  const direct = canonical.get(key) || aliases.get(key);
  if (direct) return direct;

  const [base, translation] = parentheticalParts(value);
  if (!base) return null;
  const baseKey = normalizeRoleText(base);
  const translationKey = normalizeRoleText(translation);
  const primary = canonical.get(baseKey) || aliases.get(baseKey);
  const secondary = canonical.get(translationKey) || aliases.get(translationKey);
  return primary && primary === secondary ? primary : null;
}

export function roleKey(value) {
  const key = normalizeRoleText(value);
  return key ? knownRole(value, key)?.key || key : '';
}

export function buildRoleOptions(roleValues = []) {
  const options = new Map(catalogOptions.map(option => [option.key, option]));
  for (const role of roleValues) {
    const key = normalizeRoleText(role);
    if (!key) continue;
    const label = role.trim();
    const known = knownRole(role, key);
    if (known) {
      const option = options.get(known.key) || known;
      options.set(known.key, option.terms.includes(key) ? option : { ...option, terms: [...option.terms, key] });
      continue;
    }
    const current = options.get(key);
    if (!current || label < current.label) options.set(key, makeOption(label, []));
  }
  return [...options.values()].sort((first, second) => collator.compare(first.label, second.label));
}

function matchRank(terms, query, words) {
  let best = Infinity;
  for (const term of terms) {
    if (term === query) return 0;
    if (term.startsWith(query)) best = Math.min(best, 1);
    else if (term.includes(query)) best = Math.min(best, 2);
    else if (words.every(word => term.includes(word))) best = Math.min(best, 3);
  }
  return best;
}

function normalizeLiteralRole(text) {
  return text.normalize('NFKC').toLowerCase().replaceAll('ё', 'е').replace(/\s+/g, ' ').trim();
}

function literalSearchSymbols(query) {
  return [...new Set(query.normalize('NFKC').match(/[^\p{L}\p{N}\p{M}\s]/gu))];
}

function containsSearchSymbols(value, symbols) {
  if (!symbols.length) return true;
  const literal = value.normalize('NFKC');
  return symbols.every(symbol => literal.includes(symbol));
}

function exactSearchKey(query, normalized, symbols) {
  const option = knownRole(query, normalized);
  if (!option || !symbols.length) return option?.key;
  if (option.literalTerms.has(normalizeLiteralRole(query))) return option.key;
  // A complete label with its known translation is also a valid spelling of the role.
  const parts = parentheticalParts(query);
  if (parts.length && parts.every(part => option.literalTerms.has(normalizeLiteralRole(part)))) return option.key;
}

export function searchRoleOptions(options, query = '', limit = 8) {
  if (!query.trim()) return options.slice(0, limit);
  const normalized = normalizeRoleText(query);
  const symbols = literalSearchSymbols(query);
  const exact = exactSearchKey(query, normalized, symbols);
  const available = options.filter(option => option.key === exact || containsSearchSymbols(option.label, symbols));
  if (!normalized) return symbols.length ? available.slice(0, limit) : [];

  const words = normalized.split(' ');
  return available
    .map(option => ({ option, rank: option.key === exact ? 0 : matchRank(option.terms, normalized, words) }))
    .filter(option => Number.isFinite(option.rank))
    .sort((first, second) => first.rank - second.rank || collator.compare(first.option.label, second.option.label))
    .slice(0, limit)
    .map(result => result.option);
}

export function matchesRoleFilter(roles, query = '', selectedKey = '') {
  if (selectedKey) return (roles || []).some(role => roleKey(role) === selectedKey);
  if (!query.trim()) return true;
  const normalized = normalizeRoleText(query);
  const symbols = literalSearchSymbols(query);

  const words = normalized.split(' ');
  const exact = exactSearchKey(query, normalized, symbols);
  return (roles || []).some(role => {
    const key = normalizeRoleText(role);
    const known = knownRole(role, key);
    if (exact && known?.key === exact) return true;
    if (!containsSearchSymbols(role, symbols)) return false;
    if (!normalized) return symbols.length > 0;
    if (!key) return false;
    return Number.isFinite(matchRank(known ? [...known.terms, key] : [key], normalized, words));
  });
}