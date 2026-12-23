// The waterfront and boats share the stone and beacon batches. All distances
// on the shore are measured from the center of the channel, on either bank.
export function buildQuays({box, beam}) {
  const sides = [-1, 1];
  const slate = 0x334759, iron = 0x313b49, zinc = 0x94a7ad, ivory = 0xebe4ce;
  const stone = 0xb5a490, timber = 0x9f8168, amber = 0xffbc68, bronze = 0xc68e53;

  function bank(sign, berths) {
    const block = (x,y,z,w,h,d,c,lit) => box(sign*x,y,z,w,h,d,c,lit);
    const line = (x,y,z,u,v,t,w,c) => beam([sign*x,y,z],[sign*u,v,t],w,c);
    block(20,-.075,-5,30,.244,70,0x3c4551);
    block(5.15,.08,-5,.35,.09,69.995,0x917965);
    // The dark, wet tide line sits under a pale overhanging coping.
    block(4.996,.003,-5,.069,.086,69.98,0x383f46);
    block(4.974,.071,-5,.036,.069,69.96,0x88766b);
    block(4.987,.119,-5,.089,.031,69.94,stone);
    block(5.082,.128,-5,.095,.005,69.91,0xb49a84);
    block(5.146,.13,-5,.009,.008,69.92,0xdfc59d);

    // Short ladders, timber fenders and capped piles at the stone joints.
    for (let i = -54; i <= 38; i++) {
      const z = .70*i + sign*.092;
      const top = .147 + .009*Math.sin(i*2.7);
      block(4.934,(top-.051)/2,z,.052,top+.051,.051,0x514a47);
      block(4.934,top+.006,z,.056,.012,.055,zinc);
      block(4.904,.065,z,.013,.102,.032,iron);
      if (i % 6 === 2 || i % 6 === -3) {
        for (const a of sides) block(4.934,.063,z+.225+a*.043,.013,.185,.011,zinc);
        for (let j = 0; j < 5; j++) block(4.924,.012+j*.031,z+.225,.009,.009,.092,stone);
      }
      if (i % 2 === 0) {
        block(4.970,.154,z+.074,.038,.042,.032,iron);
        block(4.970,.178,z+.074,.043,.010,.054,bronze);
      }
    }

    // Interrupt the sea rail at gangways and bridge approaches. Keep one
    // continuous length between entrances, with occasional lower marker lights.
    const gaps = berths.map(([z,,width]) => [z-width*.46, z+width*.46]);
    gaps.push([-.53,.53],[27.35,27.40]);
    gaps.sort((a,b) => a[0]-b[0]);
    let start = -38.3;
    for (const [end,next] of gaps) {
      const length = end-start, center = (start+end)/2;
      block(4.985,.227,center,.012,.012,length,0xbdbaa9);
      block(4.985,.184,center,.007,.006,length-.005,zinc);
      const sections = Math.ceil(length/.31);
      for (let i = 0; i <= sections; i++) {
        const z = start + length*i/sections;
        block(4.985,.179,z,.010,.090,.012,slate);
        if (i % 4 === 1 && i < sections) {
          block(4.940,.113,z,.012,.013,.069,0xffae5b,true);
        }
      }
      start = next;
    }

    // Stagger the lamps on the two sides. The cast hood, bracket and lens
    // give each lamp a silhouette when it crosses the bright horizon.
    for (let i = -43; i < 31; i++) {
      const z = i*.88 + sign*.18;
      if (Math.abs(z)<.52 || gaps.some(([a,b]) => z > a-.065 && z < b+.065)) continue;
      block(5.061,.166,z,.036,.074,.036,slate);
      block(5.061,.296,z,.013,.217,.013,0x667382);
      line(5.061,.394,z,4.986,.423,z,.012,bronze);
      block(4.979,.409,z,.044,.022,.043,i%5 ? amber : 0xffda9e,true);
      block(4.979,.426,z,.057,.013,.054,iron);
    }

    // Boardwalk fingers have a sloping gangway, deck planks, bracing below
    // the overhang and tall landing dolphins with alternating navigation lamps.
    for (const [z, reach, width] of berths) {
      const end = 4.954-reach, mid = (4.954+end)*.5;
      block(mid,.057,z,reach,.041,width,0x6a5045);
      const planks = Math.ceil(reach/.065);
      for (let i=0;i<planks;i++) {
        block(end+(i+.5)*reach/planks,.083,z,reach/planks-.002,.012,width+.012,
          [0xa28265,0xb59576,0xac8a6b,0x886956][i%4]);
      }
      for (const a of sides) {
        const side = z + a*(width*.5-.025);
        block(mid,.039,side,reach+.021,.021,.031,0x53423b);
        line(end+.048,.022,side,end+.224,.071,side,.017,zinc);
        for (const x of [end+.028,mid+.032,4.895]) {
          block(x,.058,side,.041,.215,.043,0x434347);
          block(x,.174,side,.047,.017,.048,0xd7cdb6);
        }
        line(4.981,.147,z+a*.083,4.77,.101,z+a*.083,.017,zinc);
        line(4.979,.222,z+a*.083,4.762,.173,z+a*.083,.009,ivory);
        block(4.776,.136,z+a*.083,.012,.075,.011,zinc);
        block(end+.028,.207,side,.019,.048,.021,bronze);
        block(end+.028,.241,side,.029,.019,.031,a<0?0xffbd6f:0xffdb9b,true);
      }
      block(end-.018,.059,z,.019,.069,width*.86,iron);
      block(end-.033,.072,z,.014,.023,width*.48,ivory);
      if (reach > .60) {
        // Ticket shelter on the wider landings. A translucent-looking
        // backlit panel and a seat face the incoming ferry.
        const center = mid-.033;
        for (const u of sides) for (const v of sides) {
          block(center+u*.114,.176,z+v*.102,.013,.171,.013,zinc);
        }
        block(center,.270,z,.302,.015,.277,0x70818d);
        block(center-.011,.279,z,.258,.009,.245,0xb3bdbe);
        block(center,.258,z,.238,.010,.196,0x485e6d);
        block(center-.121,.254,z,.014,.009,.176,0xffc578,true);
        block(center+.099,.18,z,.010,.113,.196,0x5a798b);
        block(center+.092,.211,z,.006,.039,.120,0x97bbc6,true);
        block(center+.058,.129,z,.062,.015,.160,timber);
        for (const v of sides) block(center+.058,.109,z+v*.061,.049,.038,.012,iron);
      }
    }
  }
  bank(-1,[[-31,.49,.33],[-23.5,.69,.37],[-14.1,.64,.43],[-8.3,.42,.29],
    [-3.6,.81,.50],[2.94,.61,.39],[6.15,.47,.30],[12.1,.76,.46],[20.1,.47,.32]]);
  bank(1,[[-34,.53,.31],[-20.5,.73,.44],[-12,.43,.31],[-5.58,.66,.39],
    [-2.26,.54,.31],[3.54,.84,.48],[6.72,.57,.42],[14.8,.61,.36],[23,.52,.33]]);

  // Boat coordinates use the waterline as datum. Positive local Z is forward.
  // Sheer and flare are separate from the centerline, so the bows rise and
  // narrow without stair-stepping the visible hull or the bright rubbing rail.
  function ferry(x,z,length,yaw,paint,variant) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const point = (u,h,v) => [x+length*(u*c+v*s),h*length,z+length*(v*c-u*s)];
    const part = (u,h,v,w,t,d,color,lit=false) =>
      box(...point(u,h,v),w*length,t*length,d*length,color,lit,yaw);
    const rod = (a,b,t,color,lit=false) => beam(point(...a),point(...b),length*t,color,lit);
    const hull = [
      [-.49,.085,.100],[-.457,.116,.104],[-.375,.128,.102],[-.108,.131,.099],
      [.139,.126,.103],[.255,.114,.107],[.36,.088,.118],[.453,.043,.134],[.514,.003,.151]
    ];
    part(0,.040,-.058,.212,.107,.713,paint);
    part(0,.040,-.442,.160,.108,.081,paint);
    for (const a of sides) {
      for (let i=1;i<hull.length;i++) {
        const [v0,u0,h0] = hull[i-1], [v1,u1,h1] = hull[i];
        const dx = a*(u1-u0), dz = v1-v0;
        const angle = yaw+Math.atan2(dx,dz);
        const depth = Math.hypot(dx,dz);
        const u = a*(u0+u1)*.5, v = (v0+v1)*.5, h = (h1+h0)*.5;
        box(...point(u,(h-.015)/2,v),.018*length,(h+.015)*length,(depth+.003)*length,paint,false,angle);
        // Separate gunwale and lower boot stripe catch the evening light.
        rod([a*u0,h0,v0],[a*u1,h1,v1],.019,ivory);
        rod([a*(u0+.007),.021,v0],[a*(u1+.007),.021,v1],.010,0xc8714e);
        if (i>4) rod([a*u0,h0+.043,v0],[a*u1,h1+.043,v1],.0055,0xc1c6c4);
      }
      for (const [v,u,h] of hull.slice(4)) {
        part(a*u,h+.021,v,.006,.045,.006,zinc);
      }
      // Passenger saloon, dark mullions and broken amber window patterns.
      const windows = variant===1 ? 8 : 10;
      for (let i=0; i<windows; i++) {
        const offset = -.370 + (i+.5)*.568/windows;
        const shade = (i+2*variant+(a<0?3:0))%7;
        const color = [0x375168,0xffd787,0xe2a463,0xffe1ae,0x6199af,0x24435c,0xffbe71][shade];
        part(a*.105,.165,offset,.008,.040,.568/windows-.010,color,shade!==0&&shade!==5);
      }
      part(a*.110,.132,-.081,.007,.014,.555,variant===1 ? 0x418ca0 : 0xb65039);
      // Upper deck guard rails and steps aft of the wheelhouse.
      rod([a*.098,.245,-.392],[a*.098,.245,.211],.006,ivory);
      for (let i=0;i<=6;i++) part(a*.098,.227,-.390+i*.1,.006,.037,.006,zinc);
      rod([a*.082,.110,-.464],[a*.082,.213,-.365],.009,ivory);
      part(a*.079,.262,.081,.009,.037,.102,0x81a5ae,true);
      part(a*.081,.263,.161,.008,.040,.034,0xfcd798,true);
      part(a*.094,.291,.100,.019,.011,.032,a<0 ? 0x63ddb6 : 0xff5138,true);
      part(a*.057,.238,-.157,.041,.052,.085,0xb6c0c1);
      part(a*.057,.269,-.157,.043,.011,.086,iron);
      part(a*.057,.289,-.170,.026,.031,.036,variant===2 ? 0xd38c53 : 0xad4836);
      part(a*.057,.311,-.170,.029,.015,.039,iron);
      // Two black rubber fenders hang clear of the side paint.
      for (const v of [-.300,.106]) part(a*.137,.082,v,.017,.055,.021,0x202b37);
    }
    part(0,.052,-.485,.172,.103,.015,paint);
    part(0,.103,-.100,.229,.017,.592,0xc6bba0);
    part(0,.103,-.436,.174,.016,.079,timber);
    // Taper the foredeck with the sheer line instead of letting a flat
    // rectangular slab overhang the converging bow plates.
    for (let i=5;i<hull.length;i++) {
      const [v0,u0,h0] = hull[i-1], [v1,u1,h1] = hull[i];
      const count = 4, d = (v1-v0)/count;
      for (let j=0;j<count;j++) {
        const t = (j+.5)/count, v = v0 + t*(v1-v0);
        if (v < .196) continue;
        const u = u0 + t*(u1-u0), h = h0 + t*(h1-h0);
        part(0,h-.004,v,2*u-.006,.015,d-.0004,j%2 ? stone : 0xc4b79c);
      }
    }
    part(0,.163,-.379,.172,.044,.007,slate);
    for (let i = 0; i < 4; i++) {
      part((i-1.5)*.044,.167,-.383,.034,.033,.005,i===2?0x476089:0xf6c385,i!==2);
    }
    part(0,.124,-.081,.202,.037,.601,ivory);
    part(0,.169,-.081,.204,.057,.587,0x273a4f);
    part(0,.202,-.081,.230,.018,.626,ivory);
    part(0,.224,.111,.163,.029,.198,ivory);
    part(0,.260,.116,.154,.050,.169,0x203b53);
    for (let i=-1;i<=1;i++) {
      part(i*.048,.261,.202,.040,.035,.007,i===0 ? 0xffdaa2 : 0xe6be8e,true);
    }
    part(0,.289,.114,.184,.013,.201,ivory);
    part(0,.302,.072,.086,.014,.071,slate);
    part(0,.364,.079,.010,.113,.011,ivory);
    part(0,.380,.079,.086,.008,.010,zinc);
    part(0,.413,.079,.045,.017,.016,0xded8c8);
    part(0,.435,.079,.012,.019,.013,0xff7151,true);
    rod([-.055,.306,.12],[-.055,.387,.108],.005,iron);
    rod([.048,.303,.13],[.048,.370,.134],.004,iron);
    part(0,.148,.349,.022,.061,.022,iron);
    part(0,.185,.349,.026,.018,.024,0xffe6b4,true);
  }

  ferry(-2.23,4.2,.94,-.62,0x23516a,0);
  ferry(3.68,1.9,.89,.86,0x863931,1);
  ferry(-3.65,-6,.78,-.23,0x346577,1);
  ferry(1.08,-4.1,.84,2.79,0x425472,2);
  ferry(-.7,-15,1.04,.44,0x23536f,0);
}
