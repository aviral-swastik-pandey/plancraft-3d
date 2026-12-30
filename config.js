/* PlanCraft 3D: every editable number lives in this file.
   Lengths are in millimetres, areas in square metres, money in rupees.
   Room minimums follow the widely published National Building Code of India 2016
   values. BIS replaced that code in 2026 and cities set their own rules, so check
   local bye-laws before relying on any of these. */
(function (root) {
  root.PLAN_CONFIG = {
    walls: { outer: 230, inner: 150, parapet: 150 },
    floorHeight: 3000,
    slab: 150,
    plinth: 450,

    /* Dog-legged stair. 20 risers x 150 = 3000 floor height. */
    stair: { tread: 300, riser: 150, flightWidth: 900, well: 150, landing: 950, arrival: 950 },

    /* Setbacks by plot area, as seen from the road. The first row whose maxPlotArea
       fits is used. These are placeholders for your city's table; the form can also
       override them for one plan. */
    setbacks: [
      { maxPlotArea: 60,   front: 1000, rear: 600,  left: 0,    right: 600 },
      { maxPlotArea: 85,   front: 1000, rear: 750,  left: 0,    right: 750 },
      { maxPlotArea: 120,  front: 1200, rear: 900,  left: 750,  right: 750 },
      { maxPlotArea: 200,  front: 1500, rear: 1000, left: 1000, right: 1000 },
      { maxPlotArea: 300,  front: 2500, rear: 1500, left: 1200, right: 1200 },
      { maxPlotArea: 500,  front: 3000, rear: 2000, left: 1500, right: 1500 },
      { maxPlotArea: 1e9,  front: 4500, rear: 3000, left: 2000, right: 2000 }
    ],
    /* A window needs at least this much open space outside it. */
    minOpenForWindow: 600,

    /* min = shortest clear side, minArea = smallest clear area,
       target = preferred area for [Budget, Space Saver, Comfort],
       maxRatio = longest side / shortest side before it is marked down. */
    rooms: {
      living:       { name: 'Living',           min: 2900, minArea: 11,   target: [12.5, 14, 19],  maxRatio: 1.8 },
      livingDining: { name: 'Living + dining',  min: 2900, minArea: 12.5, target: [15.5, 18, 25],    maxRatio: 2.1 },
      dining:       { name: 'Dining',           min: 2400, minArea: 7.5,  target: [8, 8.5, 12],    maxRatio: 1.8 },
      kitchen:      { name: 'Kitchen',          min: 1950, minArea: 5.2,  target: [5.8, 6.8, 9.5], maxRatio: 1.9 },
      master:       { name: 'Master bedroom',   min: 2800, minArea: 9.5,  target: [10.5, 11.8, 15.5], maxRatio: 1.6 },
      bed:          { name: 'Bedroom',          min: 2700, minArea: 9.5,  target: [9.6, 10.4, 13], maxRatio: 1.6 },
      study:        { name: 'Multi-use room',   min: 2400, minArea: 9.5,  target: [9.5, 10, 12],   maxRatio: 1.8 },
      bath:         { name: 'Bathroom',         min: 1250, minArea: 2.8,  target: [2.9, 3.3, 4.4], maxRatio: 2.2 },
      pooja:        { name: 'Pooja',            min: 950,  minArea: 1.1,  target: [1.3, 1.6, 2.4], maxRatio: 1.8 },
      passage:      { name: 'Passage',          min: 1000, minArea: 1.2,  target: [2, 2, 3],       maxRatio: 6 },
      lounge:       { name: 'Family lounge',    min: 1300, minArea: 4,    target: [4.5, 5.5, 10],  maxRatio: 2.4 },
      stair:        { name: 'Staircase',        min: 1950, minArea: 8.97, target: [8.97, 8.97, 8.97], maxRatio: 2.5 },
      parking1:     { name: 'Car porch',        min: 2700, minArea: 13.2, minLong: 4900, target: [13.3, 13.5, 16], maxRatio: 2 },
      parking2:     { name: 'Car porch (2)',    min: 4900, minArea: 25,   minLong: 5000, target: [25, 25.5, 28],   maxRatio: 1.6 },
      terrace:      { name: 'Open terrace',     min: 1200, minArea: 2.2,  target: [3, 3, 5],       maxRatio: 3 }
    },
    /* A parked car may stand partly in the front setback, so the porch only needs the rest. */
    car: { w: 1800, l: 4300, bay: 4900, minPorch: 2400 },
    bikeBay: { w: 1000, d: 2000 },

    /* Doors and windows, types as used in the RVCE drawing manual schedule. */
    openings: {
      D:  { w: 1200, h: 2100, label: 'Main door' },
      D1: { w: 900,  h: 2100, label: 'Room door' },
      D2: { w: 750,  h: 2100, label: 'Bath and pooja door' },
      O:  { w: 0,    h: 2100, label: 'Open archway' },
      W:  { w: 1500, h: 1200, sill: 900,  label: 'Window' },
      W1: { w: 1200, h: 1200, sill: 900,  label: 'Window' },
      W2: { w: 900,  h: 1200, sill: 900,  label: 'Window' },
      V:  { w: 600,  h: 450,  sill: 1800, label: 'Ventilator' }
    },
    /* Window area should be at least this share of a habitable room's floor. */
    windowToFloor: 0.10,

    /* COSTS: Bengaluru, checked 28 December 2026. Price sources are listed
       under priceSources. Other cities differ, so edit these for yours. */
    pricedOn: '28 December 2026', pricedFor: 'Bengaluru',
    /* Rate for a builder supplying labour and material, GST included, rupees per sq ft of
       built-up area: the middle of eight published 2026 price lists. rateRange is the usual low and high. */
    rates: [1900, 2200, 2750],
    rateRange: [[1700, 2200], [2000, 2600], [2500, 3200]],
    /* Share of the full rate charged for open areas. Builders publish 70 to 80% for a covered
       car porch and 60 to 80% for balconies. */
    openAreaFactor: { parking: 0.7, terrace: 0.6 },

    /* Material-wise breakup. The total is always chargeable area x rate. Materials below are
       quantities x unit prices; whatever is left of the rate is labour, contractor and taxes.
       perSqft = usual quantity per sq ft ([one floor, more floors] where it differs). Other
       quantities are measured from the plan. price = [Budget, Space Saver, Comfort]. */
    materials: [
      { id: 'cement',   name: 'Cement (50 kg)',          unit: 'bags',  perSqft: [0.40, 0.44], price: [380, 400, 420] },
      { id: 'steel',    name: 'Steel bars',              unit: 'kg',    perSqft: [3.6, 4.0],  price: [62, 66, 72] },
      { id: 'sand',     name: 'M-sand',                  unit: 'cft',   perSqft: 1.5,         price: [50, 54, 58] },
      { id: 'stone',    name: 'Aggregate (stone chips)', unit: 'cft',   perSqft: 1.5,         price: [48, 51, 55] },
      { id: 'bricks',   name: 'Bricks (9 x 4 x 3 in)',   unit: 'nos',   from: 'bricks',       price: [8.5, 9, 10] },
      { id: 'floor',    name: 'Floor tiles',             unit: 'sq m',  from: 'floor',        price: [560, 850, 1240] },
      { id: 'walltile', name: 'Bathroom and kitchen wall tiles', unit: 'sq m', from: 'wallTile', price: [515, 685, 910] },
      { id: 'main',     name: 'Main door with frame',    unit: 'nos',   from: 'mains',        price: [16000, 35000, 60000] },
      { id: 'doors',    name: 'Inside doors with frames', unit: 'nos',  from: 'doors',        price: [10000, 13000, 17000] },
      { id: 'windows',  name: 'Windows with grills',     unit: 'sq m',  from: 'windows',      price: [6200, 8500, 10800] },
      { id: 'paint',    name: 'Putty, primer and paint', unit: 'sq m',  from: 'paint',        price: [90, 130, 185] },
      { id: 'electric', name: 'Wiring, switches, lights', unit: 'sq ft', perSqft: 1,          price: [85, 120, 180] },
      { id: 'plumbing', name: 'Plumbing and bath fittings', unit: 'baths', from: 'baths',     price: [40000, 55000, 85000] },
      { id: 'kitchen',  name: 'Kitchen counter, sink and tap', unit: 'set', from: 'kitchens', price: [20000, 30000, 50000] },
      { id: 'proof',    name: 'Waterproofing',           unit: 'sq m',  from: 'proof',        price: [325, 430, 650] },
      { id: 'rail',     name: 'Railings and roof water tank', unit: 'lot', from: 'one',       price: [30000, 45000, 80000] }
    ],
    /* 9 x 4 x 3 inch bricks with 10 mm mortar, plus 5% breakage. */
    bricksPerCuM: 450,
    /* Part of the wall space filled by concrete columns and beams instead of bricks. */
    frameInWalls: 0.15,

    /* Real costs that a per sq ft rate usually leaves out: [low, high] in rupees.
       per: 'wallft' = each running foot around the plot, 'total' = share of the building cost,
       'stair' = the stair's area at that share of the rate. maybe: only if your site needs it. */
    extras: [
      { name: 'Plan approval and licence fees', range: [150000, 400000] },
      { name: 'Electricity and water connections', range: [60000, 200000] },
      { name: 'Soil test', range: [15000, 25000] },
      { name: 'Compound wall and gate', range: [1100, 1800], per: 'wallft' },
      { name: 'Safety money for surprises (10%)', range: [0.10, 0.10], per: 'total' },
      { name: 'Underground water tank, if not in your quote', range: [120000, 180000], maybe: true },
      { name: 'Borewell with pump', range: [150000, 300000], maybe: true },
      { name: 'Stair room on the roof', range: [0.7, 0.8], per: 'stair', maybe: true }
    ],
    /* Shown under the prices. */
    priceSources: [
      ['VDM Constructions price list', 'https://www.vdmconstructions.com/price-list/'],
      ['HomeRun cement prices', 'https://home-run.co/pages/price-list/cement'],
      ['Infralens sand and stone', 'https://infralens.in/prices/aggregates/bangalore'],
      ['Tata nexarc steel', 'https://www.tatanexarc.com/steel/tmt-bars/tmt-bars-in-karnataka/bangalore-price/'],
      ['HomeRun building cost guide', 'https://home-run.co/guides/house-construction-cost-in-bangalore'],
      ['Brick & Bolt packages', 'https://www.bricknbolt.com/blogs-and-articles/construction-guide/how-much-does-it-cost-to-build-a-house-in-bangalore-in-2026-a-complete-guide'],
      ['Sqft Expert packages', 'https://sqft.expert/construction-cost-in-bangalore'],
      ['Cherish Happy Home extra costs', 'https://cherishhappyhome.com/hiddencost']
    ],
    /* When the money is usually needed, as a share of the total. */
    stages: [['Foundation and plinth', 0.15], ['Columns, beams and slabs', 0.30], ['Brickwork and plaster', 0.20], ['Doors, windows and flooring', 0.15], ['Electrical and plumbing', 0.10], ['Painting and handover', 0.10]],

    /* How the total score is made up (should add to 1). */
    scoreWeights: { area: 0.3, cost: 0.25, ventilation: 0.25, privacy: 0.2 },

    options: [
      { id: 'budget',  name: 'Budget',      line: 'Smallest sensible house for this brief' },
      { id: 'saver',   name: 'Space Saver', line: 'Compact rooms with little wasted space' },
      { id: 'comfort', name: 'Comfort',     line: 'Bigger rooms where the plot allows' }
    ],

    /* Preferred compass zones, best first. Used only when Vastu is switched on. */
    vastu: {
      kitchen: ['SE', 'NW'], pooja: ['NE', 'N', 'E'], master: ['SW', 'S', 'W'],
      living: ['NE', 'N', 'E', 'NW'], livingDining: ['NE', 'N', 'E', 'NW'],
      bath: ['NW', 'W', 'S'], stair: ['SW', 'S', 'W'], bed: ['NW', 'W', 'S', 'N']
    },

    note: 'Concept only: verify with a licensed engineer and local bye-laws.'
  };
})(typeof self !== 'undefined' ? self : globalThis);
