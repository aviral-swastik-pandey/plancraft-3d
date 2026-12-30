/* Plans a 30 x 40 ft east-facing plot and prints the three options.
   Run with: node example.js */
require('./config.js');
require('./engine.js');

const FT = 304.8;
const brief = {
  width: 30 * FT, depth: 40 * FT, facing: 'E',
  floors: 2, beds: 3, baths: 3, kitchen: 'open', pooja: true,
  parking: 'car1', budget: 4500000, vastu: true, seed: 4
};

const { plans, issues } = PlanEngine.generate(brief);

for (const plan of plans) {
  const { name } = PLAN_CONFIG.options[plan.option];
  const cost = PlanEngine.price(plan, PLAN_CONFIG.rates[plan.option]);
  console.log(`\n${name}: ${Math.round(plan.area.builtUp * PlanEngine.SQFT)} sq ft built-up, about Rs ${(cost / 1e5).toFixed(1)} lakh, score ${plan.scores.total}/100`);
  for (const floor of plan.floors) {
    console.log(`  ${floor.name}`);
    for (const r of floor.rooms) console.log(`    ${r.name.padEnd(18)} ${(r.w / 1000).toFixed(2)} x ${(r.h / 1000).toFixed(2)} m`);
  }
}
for (const i of issues) if (i.kind === 'budget') console.log(`\nOver budget. Try: ${i.fixes.map(f => f.label).join('; ')}`);
