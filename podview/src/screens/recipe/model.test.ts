import {describe, expect, it} from 'vitest';
import {readRecipes} from '../../lib/ha/recipes';
import catalogJson from '../../../../podvoice/gatekeeper/podview_recipes.json';
import {
  catalog, factsLine, factsOf, formatAmount, minutesLabel, nextStep, phaseAt, portionsOf, progressOf, quantityOf, rangeDash,
  portionLabel, rankCategories, recipeCount, scaledAmount, stepMinutes, timeOf, yieldOf,
} from './model';

const recipes = readRecipes(catalogJson);
const burger = recipes.find(recipe => recipe.title === 'Burgerboller');

describe('Opskrifter model', () => {
  it('reads every recipe of the add-on\'s bundled catalogue and leaves a malformed one out', () => {
    expect(recipes).toHaveLength(8);
    expect(readRecipes([{title: 'Uden trin', steps: [], source: {url: 'https://x.dk'}}, null, catalogJson[0]]))
      .toHaveLength(1);
    // One recipe per source URL.
    expect(readRecipes([catalogJson[0], catalogJson[0]])).toHaveLength(1);
  });

  it('reads the link importer’s indexed headings and absent facts without accepting a broken source or step', () => {
    const row = {
      title: 'Koldskål', publisher: 'Mormor', categories: ['Sommer'], portions: '', description: '',
      image: '', images: [], cookingTime: '', totalTime: '', steps: ['Pisk.', 'Køl ned.', 'Servér.'],
      groups: [{title: 'Ingredienser', lines: ['1 l kærnemælk']}], phases: ['', 'Køling', ''],
      source: {url: 'https://mormor.dk/koldskaal', files: [], uploadedAt: 123},
    };
    const rows = readRecipes([{...row, steps: ['']}, {...row, source: {url: ''}}, {...row, phases: [3]}, row]);
    expect(rows).toHaveLength(1);
    const recipe = rows[0];
    if (!recipe) throw new Error('missing imported recipe');
    expect(phaseAt(recipe, 0)).toBeNull();
    expect(phaseAt(recipe, 1)).toBe('Køling');
    expect(factsOf(recipe)).toEqual([]);
    expect(recipe.image).toBeUndefined();
  });

  it('keeps a saved recipe when optional facts exceed the panel limits, preserving all steps and ingredients', () => {
    const row = {
      title: 'Rugbrød', publisher: 'x'.repeat(121), description: 'x'.repeat(1201), portions: 'x'.repeat(81),
      categories: ['x'.repeat(61), 'Brød'], phases: ['x'.repeat(401), 'Bagning'],
      steps: ['Rør dejen.', 'Bag brødet.'], groups: [{title: 'Dej', lines: ['500 g mel']}],
      source: {url: 'https://x.dk/rugbroed'},
    };
    const recipes = readRecipes([row]);
    expect(recipes).toHaveLength(1);
    const recipe = recipes[0];
    if (!recipe) throw new Error('missing imported recipe');
    expect(recipe.steps).toEqual(row.steps);
    expect(recipe.groups).toEqual(row.groups);
    expect(recipe.categories).toEqual(['Brød']);
    expect(recipe.publisher).toBeUndefined();
    expect(recipe.description).toBeUndefined();
    expect(recipe.portions).toBeUndefined();
    expect(phaseAt(recipe, 0)).toBeNull();
    expect(phaseAt(recipe, 1)).toBe('Bagning');
    expect(readRecipes([{...row, categories: Array<string>(13).fill('Brød')}])[0]?.categories).toHaveLength(12);
  });

  it('never shortens instructions or ingredients or lets a bad link through to rescue a recipe', () => {
    const row = {title: 'Rugbrød', steps: ['Bag.'], source: {url: 'https://x.dk/rugbroed'}};
    expect(readRecipes([
      {...row, steps: ['x'.repeat(4001)]},
      {...row, groups: [{title: 'Dej', lines: ['x'.repeat(401)]}]},
      {...row, source: {url: 'javascript:bad()'}},
      {...row, image: 'javascript:bad()'},
      {...row, phases: [3]},
    ])).toEqual([]);
  });

  it('ranks categories by count, then name, and filters the catalogue alphabetically', () => {
    expect(rankCategories(recipes).map(item => item.name)).toEqual([
      'Brød og bagværk', 'Madpakker', 'Aftensmad', 'Morgenmad',
    ]);
    expect(catalog(recipes, 'Madpakker').map(recipe => recipe.title)).toEqual([
      'Hjemmelavede müslibarer', 'Pizzaboller med hytteost', 'Protein bagels med hytteost',
    ]);
    expect(recipeCount(1)).toBe('1 opskrift');
  });

  it('names the step in progress and the phases', () => {
    if (!burger) throw new Error('Burgerboller is in the seed');
    expect(progressOf(burger, []).label).toBe('Trin 1 af 5');
    expect(progressOf(burger, [0, 2]).label).toBe('Trin 2 af 5');
    expect(progressOf(burger, [0, 1, 2, 3, 4]).label).toBe('Alle trin er gjort');
    expect(nextStep(burger, [0])).toBe(1);
    expect(phaseAt(burger, 4)).toBe('Bagning');
    expect(factsOf(burger)[0]).toBe('15 stk.');
    expect(rangeDash('12-15 min.')).toBe('12–15 min.');
  });

  it('reads an ingredient\'s amount and unit, and scales it with the portions (O9)', () => {
    const scale = (line: string, factor: number) => {
      const quantity = quantityOf(line);
      return quantity ? `${scaledAmount(quantity, factor)} | ${quantity.text}` : null;
    };
    expect(scale('630 g hvedemel', 1)).toBe('630 g | hvedemel');
    expect(scale('630 g hvedemel', 20 / 15)).toBe('840 g | hvedemel');
    expect(scale('350 ml koldt vand', 20 / 15)).toBe('465 ml | koldt vand');
    expect(scale('2 æg', 1)).toBe('2 | æg');
    // Counted things round to whole numbers or halves (G7 #24): never »2¾ æg«.
    expect(scale('2 æg', 20 / 15)).toBe('2½ | æg');
    expect(scale('3 fed hvidløg', 0.5)).toBe('1½ fed | hvidløg');
    expect(scale('4 stk. løg', 1.3)).toBe('5 | løg');
    expect(scale('1 æg', 0.3)).toBe('½ | æg');
    expect(formatAmount(2.75, '')).toBe('3');
    expect(scale('1½ tsk bagepulver', 2)).toBe('3 tsk | bagepulver');
    expect(scale('½ tsk salt', 1)).toBe('½ tsk | salt');
    expect(scale('4–6 dl hønsebouillon', 0.5)).toBe('2–3 dl | hønsebouillon');
    expect(scale('1 håndfuld frisk persille', 1)).toBe('1 håndfuld | frisk persille');
    expect(scale('Sesamfrø', 1)).toBeNull();
    expect(scale('Fintrevet skal af ½ citron', 1)).toBeNull();
    expect(formatAmount(0.1, 'tsk')).toBe('¼');
    expect(formatAmount(1.25, 'l')).toBe('1,3');
  });

  it('gives every recipe the same facts: the yield and ONE short time, only the ones that exist, never cut', () => {
    // Every recipe in the data: short, long, without a time, without a yield, with »Ingen …«.
    for (const recipe of recipes) {
      const facts = factsOf(recipe);
      expect(facts.length).toBeGreaterThan(0);
      expect(facts.length).toBeLessThanOrEqual(2);
      for (const fact of facts) {
        expect(fact).not.toMatch(/^(ingen|ikke)\b/i);
        expect(fact).not.toMatch(/\bmin\.|\btimer?\b|…/);
      }
    }
    const make = (fields: Record<string, string>) => ({title: 'x', steps: ['x'], source: {url: 'https://x'},
      ...fields});
    // The total first, else the rise, else the cooking, else the baking.
    expect(timeOf(make({totalTime: '35 min. i alt', baking: 'Ca. 25 min. bagetid'}))).toBe('35 min i alt');
    expect(timeOf(make({waiting: '2-3 timer hævning', baking: '12-15 min. bagetid'}))).toBe('2–3 t hævning');
    expect(timeOf(make({waiting: 'Ingen hævetid', baking: '25-30 min. bagetid'}))).toBe('25–30 min bagetid');
    expect(timeOf(make({cookingTime: '20 minutter'}))).toBe('20 min');
    expect(timeOf(make({}))).toBeNull();
    expect(yieldOf(make({portions: 'Ca. 15 stk.'}))).toBe('ca. 15 stk.');
    expect(yieldOf(make({portions: '4 personer'}))).toBe('4 pers.');
    expect(yieldOf(make({}))).toBeNull();
    expect(factsOf(make({baking: 'Ca. 15 min. bagetid'}))).toEqual(['ca. 15 min bagetid']);
    // A line starts with a capital, wherever its first fact comes from.
    expect(factsLine(['ca. 15 stk.', '1 t i alt'])).toBe('Ca. 15 stk. · 1 t i alt');
    expect(factsLine([null, 'hæver natten over'])).toBe('Hæver natten over');
    expect(factsLine([])).toBe('');
    expect(portionLabel(4, 'personer')).toBe('4 pers.');
    expect(portionLabel(20, 'stk.')).toBe('20 stk.');
  });

  it('reads the yield the stepper changes, and leaves a range alone', () => {
    const stepperOf = (portions: string) =>
      portionsOf({title: 'x', steps: ['x'], portions, source: {url: 'https://x'}});
    expect(stepperOf('15 stk.')).toEqual({base: 15, unit: 'stk.', step: 5, min: 5, max: 40});
    expect(stepperOf('4 personer')).toEqual({base: 4, unit: 'personer', step: 1, min: 1, max: 16});
    expect(stepperOf('Ca. 15 stk.')?.base).toBe(15);
    expect(stepperOf('8–10 stk.')).toBeNull();
  });

  it('finds the time a step names for its timer (O3)', () => {
    if (!burger) throw new Error('Burgerboller is in the seed');
    expect(burger.steps.map(stepMinutes)).toEqual([6, 30, null, 120, 12]);
    expect(stepMinutes('Bag 25–30 min. ved 180 °C')).toBe(25);
    expect(stepMinutes('Forvarm ovnen til 200 °C varmluft.')).toBeNull();
  });

  it.each([
    ['Bag i 1 time og 30 minutter.', 90], ['Bages 1 t. 15 min midt i ovnen', 75], ['Kog 2 timer, 10 min', 130],
    ['Lad det hæve 1½ time', 90], ['Hæv i 1 1/2 time', 90], ['Hvil ½ time', 30], ['Kog 1/2 time', 30],
    ['Lad hvile en halv time.', 30], ['Simrer halvanden time', 90], ['Lad det hæve i en time', 60],
    ['Hæv 1,5 timer', 90], ['Bag 1½–2 timer', 90], ['Vend den efter 1 minut', 1], ['Rør i 10 min. og bag 1 time', 10],
    ['Hæv 2 timer. 10 min før slut tændes ovnen', 120],
    ['Tag 2 æg og 3 dl mælk', null], ['Skær 1 tomat i både', null], ['Form 12 boller', null],
  ])('%s → %s min', (step, minutes) => {
    expect(stepMinutes(step)).toBe(minutes);
    expect(minutesLabel(30)).toBe('30 min');
    expect(minutesLabel(120)).toBe('2 t');
    expect(minutesLabel(90)).toBe('1½ t');
  });
});
