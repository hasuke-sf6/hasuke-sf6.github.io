/* ============================================================
   SF6占いキャラ診断 v5 エンジン（DOM非依存の純ロジック）
   最終仕様書 final-spec-v1.md が正本。
   - タイプ計算（日柱・本命星）／v5スコア（λ=0.25・九星K-A）
   - 静的TOP3・プール定義A／散らしツリー／指名入れ替え
     （ヤスミン・豪鬼・ジュリ・ディージェイ・ルーク）
   - 矯正レイヤー（§8.3 優先順位型の選択・本命キャップ）
   - 同点ペア（§9）／理由文組み立て（reason-generator-v1.py 移植）
   - 詳細側テキスト生成（detail-content-v1.md §4）
   - 記録ペイロード／共有URLトークン
   Node（テスト）とブラウザ（ページ）の両方から使う。
   ============================================================ */
"use strict";

const URANAI_LAMBDA = 0.25;
const NEUTRAL_LABEL = "どちらでもない";
const MATERIAL_VERSION = "v5-5";

/* ---------- 小物 ---------- */
function pyRound6(x) {
  /* Python round(x, 6)（銀行丸め）の近似再現 */
  const y = x * 1e6;
  const f = Math.floor(y);
  const d = y - f;
  if (d > 0.5) return (f + 1) / 1e6;
  if (d < 0.5) return f / 1e6;
  return (f % 2 === 0 ? f : f + 1) / 1e6;
}
function cmpName(a, b) { return a < b ? -1 : (a > b ? 1 : 0); }
function cosine(u, v) {
  let dot = 0, nu = 0, nv = 0;
  for (let i = 0; i < 3; i++) { dot += u[i] * v[i]; nu += u[i] * u[i]; nv += v[i] * v[i]; }
  return dot / (Math.sqrt(nu) * Math.sqrt(nv));
}
function medianOf(arr) {
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/* ---------- カレンダー計算（§2） ---------- */
function dayPillarNumber(y, m, d) {
  const base = Date.UTC(2000, 0, 1);
  const t = Date.UTC(y, m - 1, d);
  const diff = Math.round((t - base) / 86400000);
  return ((54 + diff) % 60 + 60) % 60 + 1;
}
function digitRoot(year) {
  let s = year;
  while (s >= 10) {
    let t = 0;
    String(s).split("").forEach(function (ch) { t += Number(ch); });
    s = t;
  }
  return s;
}
function starNumberForYear(year) {
  let star = 11 - digitRoot(year);
  if (star >= 10) star -= 9;
  return star;
}
function appliedYear(y, m, d) {
  return (m > 2 || (m === 2 && d >= 4)) ? y : y - 1;
}
function honmeiStarNumber(y, m, d) {
  return starNumberForYear(appliedYear(y, m, d));
}
/* 2月3〜5日生まれの救済：もう一方の本命星（§2.4）。対象外は null */
function altStarNumber(y, m, d) {
  if (m !== 2 || d < 3 || d > 5) return null;
  const ay = appliedYear(y, m, d);
  const other = (ay === y) ? y - 1 : y;
  const s = starNumberForYear(other);
  return s === honmeiStarNumber(y, m, d) ? null : s;
}

const STAR_NAMES = ["", "一白水星", "二黒土星", "三碧木星", "四緑木星", "五黄土星",
                    "六白金星", "七赤金星", "八白土星", "九紫火星"];

/* ---------- 質問定義 ---------- */
const CORR_QUESTIONS = [
  { id: "Q1", text: "攻めの軸は、どっちに置きたいですか",
    plus: "相手を固めたあと、打撃と見せかけて投げで崩す駆け引きを、攻めの中心にしたい",
    minus: "相手を固めたあと、そのまま打撃で押し切る攻めが、中心の方がいい" },
  { id: "Q2", text: "攻撃の好みはどっちですか？",
    plus: "一発の重い攻撃が好き", minus: "速い技をたくさん当てたい" },
  { id: "Q3", text: "戦う距離の好みはどっちですか？",
    plus: "遠くから弾や長い技で戦いたい", minus: "近づいて殴り合いたい" },
  { id: "Q4", text: "駆け引きの好みはどっちですか？",
    plus: "相手を読む駆け引きが好き", minus: "反応の速さで勝負したい" },
  { id: "Q5", text: "戦い方のかたちは、どっちが好みですか",
    plus: "仕掛けやクセのある戦い方が好き", minus: "分かりやすく素直な戦い方が好き" },
  { id: "Q6", text: "戦い方はどっち寄りですか？",
    plus: "自分から攻めていきたい", minus: "守って相手の攻めを捌きたい" }
];

/* 散らしツリー（質問文下書き §2／仕様 §6.4・§6.5・§6.6・§6.7）。
   core は理由文の部分引用（§8.6・§10.3）に使う核の句。 */
const TREES = {
  fast: { code: "F", name: "高速機動組", cost: 2, kind: "A",
    members: ["キャミィ", "C.ヴァイパー", "ラシード", "キンバリー", "ヤスミン", "舞", "ジュリ", "ジェイミー"],
    branch: [], swapChar: "ヤスミン",
    questions: [
      { text: "スピードで翻弄する戦い方、どんな持ち味が好きですか",
        plus: { label: "飛び道具も混ぜて、離れたところからも翻弄したい", core: "飛び道具も混ぜて翻弄したい", targets: ["ヤスミン", "舞"] },
        minus: { label: "接近して、フェイントやステップで相手の裏をかきたい", core: "フェイントやステップで相手の裏をかきたい", targets: ["C.ヴァイパー", "ラシード", "キンバリー"] } },
      { text: "戦いの中に『溜める』仕掛け、ある方が好きですか",
        plus: { label: "ストックやモードを溜めて、ここぞで解放するのが好き", core: "溜めて、ここぞで解放するのが好き", targets: ["ジュリ", "ジェイミー", "ヤスミン", "キンバリー", "舞"] },
        minus: { label: "『溜める』仕掛けなしで、いつでも全開のスピードで押し切りたい", core: "いつでも全開のスピードで押し切りたい", targets: ["キャミィ", "C.ヴァイパー", "ラシード"] } },
      /* Q3（ジュリ専用枠・2026-12-24裁定、設計メモ§38）：
         Q1=−（接近して裏をかく）∧ Q2=+（溜めて解放）の経路
         でのみ出す分岐質問。根拠はスピード・リーチ・ビジュアル */
      { text: "近づいて攻めるとき、触り方はどっちが好みですか",
        askIf: (ans) => ans[0] === -1 && ans[1] === 1,
        plus: { label: "スピードもリーチも両方欲しい。見た目も好みのキャラで戦いたい", core: "スピードとリーチと見た目で選びたい", targets: ["ジュリ"] },
        minus: { label: "リーチは要らない。懐に潜り込んで攻め続けたい", core: "懐に潜り込んで攻め続けたい", targets: ["キンバリー", "ジェイミー"] } },
      /* Q4（ディージェイ専用枠・2026-12-24裁定、設計メモ§38）：
         Q1=− ∧ Q2=−（全開のスピード）の経路でのみ出す分岐質問。
         根拠はスピードとフェイント */
      { text: "裏のかき方、もう一味つけるならどっちですか",
        askIf: (ans) => ans[0] === -1 && ans[1] === -1,
        plus: { label: "スピードとフェイントで、最後まで翻弄し続けたい", core: "スピードとフェイントで翻弄したい", targets: ["ディージェイ"] },
        minus: { label: "裏をかくのは一瞬でいい。あとはまっすぐ押し切りたい", core: "あとはまっすぐ押し切りたい", targets: ["キャミィ", "C.ヴァイパー", "ラシード"] } }
    ] },
  enkyori: { code: "L", name: "遠距離・空間支配組", cost: 2, kind: "A",
    members: ["JP", "ダルシム", "イングリッド", "サガット"], branch: [],
    questions: [
      { text: "距離を取って戦うなら、相手の追い詰め方はどっちが好みですか",
        plus: { label: "道具を置いて、相手の動ける場所を先に塞いでいきたい", core: "相手の動ける場所を先に塞いでいきたい", targets: ["JP", "イングリッド"] },
        minus: { label: "長いリーチで、相手が近づく前に一方的に触り続けたい", core: "相手が近づく前に一方的に触り続けたい", targets: ["ダルシム"] } },
      { text: "決め手はどっちに寄せたいですか",
        plus: { label: "じわじわ追い詰めて、逃げ場をなくして勝ちたい", core: "逃げ場をなくして勝ちたい", targets: ["JP", "ダルシム", "イングリッド"] },
        minus: { label: "要所の一発は重く、大きく勝ちたい", core: "要所の一発は重く、大きく勝ちたい", targets: ["サガット"] } }
    ] },
  tosshin: { code: "R", name: "突進パワー組", cost: 2, kind: "A",
    members: ["E.本田", "ケン", "テリー", "リリー", "ルーク"], branch: ["マリーザ"],
    questions: [
      { text: "攻め込むときの気持ちよさは、どっちですか",
        plus: { label: "一発の重みを感じながら、ぐいぐい押し込んでいきたい", core: "一発の重みを感じながら、ぐいぐい押し込んでいきたい", targets: ["E.本田", "マリーザ"] },
        minus: { label: "まっすぐ一直線に詰めて、勢いで押し切りたい", core: "まっすぐ一直線に詰めて、勢いで押し切りたい", targets: ["ケン", "テリー", "ルーク", "リリー"] } },
      { text: "勝ち方のかたちは、どっちが好みですか",
        plus: { label: "一発一発を重く、少ない手数で決めたい", core: "一発一発を重く、少ない手数で決めたい", targets: ["E.本田", "マリーザ", "サガット"] },
        minus: { label: "手数を重ねて、攻めを切らさず畳みかけたい", core: "手数を重ねて、攻めを切らさず畳みかけたい", targets: ["ケン", "リリー", "ルーク"] } },
      /* Q3（ルーク専用枠・2026-12-24裁定、設計メモ§38）：
         静的1位がケンのタイプで Q1=− ∧ Q2=−（一直線＋手数）の
         経路でのみ出す分岐質問。根拠はスーパースタンダード。
         この質問はボーナスを持たないゲート専用（ルークは
         Q1−・Q2−の対象にも入っており、ここでさらに重ねると
         ボーナスだけで上位に入って入れ替えが発動しなくなる
         ため。持ち上げるのは指名入れ替えの役目にする） */
      { text: "その一直線な攻め、型の好みはどっちですか",
        askIf: (ans, st) => ans[0] === -1 && ans[1] === -1 && st.first === "ケン",
        plus: { label: "基本が全部そろった、スーパースタンダードな型が好き", core: "スーパースタンダードな型が好き", targets: [] },
        minus: { label: "標準より、勢いと荒々しさのある型が好き", core: "勢いと荒々しさのある型が好き", targets: [] } }
    ] },
  dan: { code: "G", name: "弾の基本組", cost: 2, kind: "A",
    members: ["ガイル", "リュウ"], branch: [], swapChar: "豪鬼",
    questions: [
      { text: "飛び道具で戦うなら、どっちの構えが好みですか",
        plus: { label: "自分の陣地を固めて、来た相手を捌き切りたい", core: "自分の陣地を固めて、来た相手を捌き切りたい", targets: ["ガイル"] },
        minus: { label: "攻めも守りもそつなくこなす、万能な型で戦いたい", core: "万能な型で戦いたい", targets: ["リュウ"] } },
      { text: "その万能さ、攻めの寄せ方はどっちが好みですか",
        plus: { label: "体力の少なさには目をつぶってでも、圧倒的な火力で押し切りたい", core: "圧倒的な火力で押し切りたい", targets: ["豪鬼"] },
        minus: { label: "手堅さも大事に、安定して戦い続けたい", core: "安定して戦い続けたい", targets: ["リュウ", "ガイル"] } }
    ] },
  chikuseki: { code: "S", name: "蓄積・投げ組", cost: 1, kind: "A",
    members: ["アルジュン", "マノン"], branch: [],
    questions: [
      { text: "力を溜めて戦うなら、楽しさはどっちにありますか",
        plus: { label: "盤面に仕掛けを置いて、相手を自分の形に嵌めたい", core: "相手を自分の形に嵌めたい", targets: ["アルジュン"] },
        minus: { label: "一手ごとに自分の技が育っていく手応えが欲しい", core: "自分の技が育っていく手応えが欲しい", targets: ["マノン"] } }
    ] },
  qf: { code: "K", name: "コマ投げ組", cost: 2, kind: "QF",
    members: ["アレックス", "ザンギエフ", "マノン", "リリー"], branch: [],
    questions: [
      { text: "相手を捕まえて投げる攻め、あなたの好みはどっちですか",
        plus: { label: "捕まえたら離さず、一方的に攻め続けたい", core: "捕まえたら離さず、一方的に攻め続けたい", targets: ["アレックス"] },
        minus: { label: "堅く守って、隙を見た一発の投げで決めたい", core: "隙を見た一発の投げで決めたい", targets: ["ザンギエフ"] } },
      { text: "では、投げへの寄せ方はどっちですか",
        plus: { label: "投げと打撃の二択を、しつこく迫り続けたい", core: "投げと打撃の二択を、しつこく迫り続けたい", targets: ["マノン"] },
        minus: { label: "風とスピードで翻弄してから、捕まえたい", core: "風とスピードで翻弄してから、捕まえたい", targets: ["リリー"] } }
    ] },
  reach: { code: "W", name: "リーチ組", cost: 1, kind: "TOP3",
    members: ["エド", "エレナ"], branch: [],
    questions: [
      { text: "間合いを取って戦うなら、どっちの余裕が欲しいですか",
        plus: { label: "相手の手を読み切って、差し返す精密さで勝ちたい", core: "差し返す精密さで勝ちたい", targets: ["エド"] },
        minus: { label: "傷ついても立て直せる、回復の余裕を持ちたい", core: "回復の余裕を持ちたい", targets: ["エレナ"] } }
    ] }
};
const TREE_ORDER = ["fast", "enkyori", "tosshin", "dan", "chikuseki", "qf", "reach"];
const TIE_PAIRS = [
  { id: "viper", code: "V", members: ["C.ヴァイパー", "ラシード"],
    text: "翻弄するなら、仕掛けの質はどっちが好みですか",
    plus: { label: "フェイントと仕掛けの多さで、相手を惑わせたい", char: "C.ヴァイパー" },
    minus: { label: "風のように動き回る速さそのもので、翻弄したい", char: "ラシード" } },
  { id: "honda", code: "H", members: ["E.本田", "テリー"],
    text: "詰めるときの気持ちよさは、どっちですか",
    plus: { label: "どっしり構えて、重い一発で押し込みたい", char: "E.本田" },
    minus: { label: "ベーシックな技のつながりで、まっすぐ攻め続けたい", char: "テリー" } }
];
function tiePartner(char) {
  for (const p of TIE_PAIRS) {
    if (p.members[0] === char) return p.members[1];
    if (p.members[1] === char) return p.members[0];
  }
  return null;
}

/* タグの接点の読み口（detail-content-v1.md §4.3） */
const TAG_READINGS = {
  "弾": "飛び道具で相手を動かす持ち味",
  "溜め": "溜めて待って出す持ち味",
  "設置": "設置で盤面を作る持ち味",
  "コマ投げ": "コマンド投げを核にする持ち味",
  "リーチ": "長い通常技で間合いを管理する持ち味",
  "突進": "突進で距離を詰める持ち味",
  "毒": "毒の蓄積で崩す持ち味",
  "蓄積": "溜めて育てる蓄積の持ち味",
  "機動力": "機動力で翻弄する持ち味",
  "フェイント": "フェイントで択をずらす持ち味",
  "アーマー": "受けて押し込む持ち味",
  "構え": "構えを核にする持ち味",
  "テレポート": "テレポートで空間を操る持ち味",
  "回復": "回復で立て直す持ち味",
  "高火力": "一発の重さを軸にする持ち味",
  "カウンター・差し返し": "差し返しと迎撃を核にする持ち味",
  "空中戦": "空中からの攻めを核にする持ち味"
};

/* 好みの句（reason-generator-v1.py PREF_PHRASE／pref_phrase） */
const PREF_PHRASE = {
  "0,1": "自分から攻め込む", "0,-1": "距離を保って戦う",
  "1,1": "読みの深さを楽しむ", "1,-1": "反応で勝負する",
  "2,1": "仕掛けの多い戦いを楽しむ", "2,-1": "基本を大切にする"
};
function prefPhrase(vec) {
  let bi = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(vec[i]) > Math.abs(vec[bi])) bi = i;
  return PREF_PHRASE[bi + "," + (vec[bi] >= 0 ? 1 : -1)];
}

function createEngine(DATA) {
  const CHARS = DATA.charOrder;

  /* ---------- 静的計算（§3・§4） ---------- */
  function typeVec(n) {
    const animal = DATA.numberToAnimal[n];
    const color = DATA.colorCycle[(n - 1) % 10];
    const base = DATA.animalProfile[animal];
    const mod = DATA.colorMod[color];
    return [base[0] + mod[0], base[1] + mod[1], base[2] + mod[2]];
  }
  function computeStatic(n, starNumber) {
    const animal = DATA.numberToAnimal[n];
    const color = DATA.colorCycle[(n - 1) % 10];
    const vec = typeVec(n);
    const aScore = {}, tScore = {}, mScore = {}, tagAff = {};
    for (const c of CHARS) {
      aScore[c] = cosine(vec, DATA.charAxis[c]);
      const aff = {};
      let sum = 0;
      for (const t of DATA.charTags[c]) {
        aff[t] = cosine(vec, DATA.tagSig[t]);
        sum += Math.max(0, aff[t]);
      }
      tagAff[c] = aff;
      tScore[c] = sum / DATA.charTags[c].length;
    }
    const kyuseiAdd = {};
    let starName = null;
    if (starNumber) {
      starName = STAR_NAMES[starNumber];
      const affTags = DATA.starAffinity[starName];
      for (const c of CHARS) {
        let hit = 0;
        for (const t of DATA.charTags[c]) if (affTags.indexOf(t) >= 0) hit++;
        kyuseiAdd[c] = DATA.kyuseiWeight * hit / affTags.length;
      }
    }
    for (const c of CHARS) {
      mScore[c] = aScore[c] + URANAI_LAMBDA * tScore[c] + (kyuseiAdd[c] || 0);
    }
    const mOrder = CHARS.slice().sort((a, b) =>
      (-pyRound6(mScore[a]) + pyRound6(mScore[b])) || (-aScore[a] + aScore[b]) || cmpName(a, b));
    const aOrder = CHARS.slice().sort((a, b) =>
      (-pyRound6(aScore[a]) + pyRound6(aScore[b])) || (-mScore[a] + mScore[b]) || cmpName(a, b));
    const tOrder = CHARS.slice().sort((a, b) =>
      (-pyRound6(tScore[a]) + pyRound6(tScore[b])) || (-aScore[a] + aScore[b]) || cmpName(a, b));
    const rm = {}, ra = {}, rt = {};
    mOrder.forEach((c, i) => { rm[c] = i + 1; });
    aOrder.forEach((c, i) => { ra[c] = i + 1; });
    tOrder.forEach((c, i) => { rt[c] = i + 1; });
    const first = mOrder[0];
    const second = aOrder.find(c => c !== first);
    const used = new Set([first, second]);
    function surprise(pool, hi, lo) {
      const cand = pool.filter(c => (rt[c] <= hi && ra[c] >= lo) || (ra[c] <= hi && rt[c] >= lo));
      if (!cand.length) return [null, null];
      cand.sort((a, b) => (Math.min(ra[a], rt[a]) - Math.min(ra[b], rt[b])) ||
                          (-Math.abs(ra[a] - rt[a]) + Math.abs(ra[b] - rt[b])) || cmpName(a, b));
      const c = cand[0];
      return [c, rt[c] <= hi ? "道具が刺さる" : "方向だけ合う"];
    }
    let [third, thirdSide] = surprise(CHARS.filter(c => !used.has(c)), 6, 13);
    let relaxed = false;
    if (third === null) {
      relaxed = true;
      const pool = CHARS.filter(c => !used.has(c) && Math.min(ra[c], rt[c]) <= 9);
      pool.sort((a, b) => (-Math.abs(ra[a] - rt[a]) + Math.abs(ra[b] - rt[b])) ||
                          (Math.min(ra[a], rt[a]) - Math.min(ra[b], rt[b])) || cmpName(a, b));
      third = pool[0];
      thirdSide = rt[third] < ra[third] ? "道具が刺さる" : "方向だけ合う";
    }
    const S = {};
    for (const c of CHARS) S[c] = Math.max(0, 7 - ra[c]) + Math.max(0, 7 - rt[c]);
    const top3 = [first, second, third];
    const rest = CHARS.filter(c => top3.indexOf(c) < 0);
    rest.sort((a, b) => (-S[a] + S[b]) || (rm[a] - rm[b]) || cmpName(a, b));
    const pool = top3.concat(rest.slice(0, 3));
    const ss = pool.map(c => S[c]).sort((a, b) => b - a);
    const gaps = [];
    for (let i = 0; i < ss.length - 1; i++) gaps.push(ss[i] - ss[i + 1]);
    const nz = gaps.filter(g => g !== 0);
    const u = nz.length ? medianOf(nz) : 0;
    return {
      number: n, animal, color, vec, starNumber: starNumber || null, starName,
      aScore, tScore, mScore, kyuseiAdd, tagAff, rm, ra, rt,
      mOrder, aOrder, tOrder, first, second, third, thirdSide, relaxed,
      top3, pool, S, u, uPrime: Math.min(u, 2) * 2, honmei: first
    };
  }
  function branchOf(st, main) {
    if (!main) return "nomain";
    if (st.top3.indexOf(main) >= 0) return "top3";
    if (st.pool.indexOf(main) < 0) return "out";
    return "question";
  }

  /* ---------- 最終順位（CL2 final_ranking 移植） ---------- */
  function finalRanking(listOrder, S, bonus, honmei) {
    const idx = {};
    listOrder.forEach((c, i) => { idx[c] = i; });
    const ranked = listOrder.slice().sort((a, b) => {
      const d1 = (S[b] + (bonus[b] || 0)) - (S[a] + (bonus[a] || 0));
      if (d1) return d1;
      const d2 = (bonus[b] || 0) - (bonus[a] || 0);
      if (d2) return d2;
      const d3 = S[b] - S[a];
      if (d3) return d3;
      return idx[a] - idx[b];
    });
    const pos = ranked.indexOf(honmei);
    let capFired = false;
    if (pos >= 3) {
      ranked.splice(pos, 1);
      ranked.splice(2, 0, honmei);
      capFired = true;
    }
    return { ranked, capFired, honmeiPosNoCap: pos };
  }

  /* ---------- 矯正の表示基礎（§8.4・§4.2 T2） ----------
     2026-12-24 蓮見さん裁定で仕様文面が正と確定（実装
     申し送り1・2はゴールデン優先が誤りとしてクローズ）。
     第3引数 base は表示合成の土台で、分岐(c) では
     「散らし＋入れ替え後の表示」を渡す（付録A項目44の
     裁定：散らしで動いた結果を矯正ボーナス0を理由に
     静的TOP3へ巻き戻さない。散らしが無効だった場合は
     土台そのものが静的TOP3になる）。
     矯正の有効なボーナスが1つも付かなかった場合は土台を
     そのまま土台の順で表示する。ボーナスが付いた場合は
     最終順位の集合を取り、表示順は「土台に残ったメンバー
     は土台の順、新規メンバーは最終順位の順で後ろに
     付ける」（T2の原則）。 */
  function corrDisplayTop3(ranked, bonus, base) {
    const hasBonus = Object.keys(bonus).some(c => (bonus[c] || 0) > 0);
    if (!hasBonus) return base.slice();
    const set = ranked.slice(0, 3);
    const retained = base.filter(c => set.indexOf(c) >= 0);
    const newcomers = set.filter(c => base.indexOf(c) < 0);
    return retained.concat(newcomers);
  }

  /* ---------- 散らし（§6） ---------- */
  function treeTriggered(st, treeId) {
    const t = TREES[treeId];
    if (t.kind === "A") {
      const targets = treeId === "tosshin" ? t.members.concat(t.branch) : t.members;
      return targets.indexOf(st.first) >= 0;
    }
    if (t.kind === "QF") {
      if (st.pool.indexOf("アレックス") < 0) return false;
      return ["ザンギエフ", "マノン", "リリー"].some(c => st.pool.indexOf(c) >= 0);
    }
    /* TOP3型（リーチ組） */
    return st.top3.indexOf("エド") >= 0 || st.top3.indexOf("エレナ") >= 0;
  }
  function planDispersion(st) {
    /* 優先順：A型ツリー → QF → リーチ。散らし小計の予算は2問 */
    const plan = [];
    let budget = 2;
    for (const id of TREE_ORDER) {
      const t = TREES[id];
      if (!treeTriggered(st, id)) continue;
      if (t.cost > budget) continue;
      plan.push(id);
      budget -= t.cost;
    }
    return plan;
  }
  function expandList(tree) {
    const out = tree.members.concat(tree.branch);
    const targets = [];
    for (const q of tree.questions) {
      for (const side of ["plus", "minus"]) {
        for (const c of q[side].targets) if (targets.indexOf(c) < 0) targets.push(c);
      }
    }
    targets.sort(cmpName);
    for (const c of targets) if (out.indexOf(c) < 0) out.push(c);
    return out;
  }
  /* answers: {treeId: [side, ...]}（QF は K1 の中立のときだけ2件目あり） */
  function applyDispersion(st, plan, answers, opts) {
    opts = opts || {};
    const expPool = st.pool.slice();
    for (const id of plan) {
      for (const c of expandList(TREES[id])) {
        if (expPool.indexOf(c) < 0) expPool.push(c);
      }
    }
    const bonus = {};
    const usedAnswers = [];
    let anyBonus = false;
    for (const id of plan) {
      const tree = TREES[id];
      const ans = answers[id] || [];
      ans.forEach((side, qi) => {
        if (side === 0 || side === null) return;
        const q = tree.questions[qi];
        if (!q) return;
        const sideDef = side > 0 ? q.plus : q.minus;
        for (const c of sideDef.targets) {
          bonus[c] = (bonus[c] || 0) + st.uPrime;
          anyBonus = true;
        }
        usedAnswers.push({ kind: "disp", tree: id, qIndex: qi, side, core: sideDef.core });
      });
    }
    if (!anyBonus) {
      return { display: st.top3.slice(), ranking: null, bonus, anyBonus: false,
               swapApplied: false, akumaSwap: false, juriSwap: false,
               lukeSwap: false, djSwap: false,
               capFired: false, expPool, usedAnswers };
    }
    /* 静的TOP3保護（2026-12-31裁定・A案、診断レポート§5.4候補1）：
       散らしの再順位付けで静的TOP3メンバーが押し出されないよう、
       静的TOP3にはボーナスと同格の保護点（u'）を順位付け専用の
       ボーナスとして加算する。戻り値の bonus（回答ボーナスその
       もの）には含めない */
    const rankBonus = Object.assign({}, bonus);
    for (const c of st.top3) rankBonus[c] = (rankBonus[c] || 0) + st.uPrime;
    const fr = finalRanking(expPool, st.S, rankBonus, st.honmei);
    let display = fr.ranked.slice(0, 3);
    let swapApplied = false;
    const fastAns = answers.fast || [];
    /* ヤスミン入れ替えの発動範囲の絞り込み（2026-12-24裁定、
       設計メモ§38）：散らし最終順位で4〜5位（次点・次々点）に
       いた場合だけ拾う。それより深い順位からの指名はしない */
    const yasPos = fr.ranked.indexOf("ヤスミン");
    if (plan.indexOf("fast") >= 0 && fastAns[0] === 1 && fastAns[1] === 1 &&
        display.indexOf("ヤスミン") < 0 && yasPos >= 3 && yasPos <= 4 &&
        !opts.skipSwap) {
      const exclude = new Set([st.honmei]);
      if (opts.mainChar) exclude.add(opts.mainChar);
      let dropIdx = -1;
      for (let i = display.length - 1; i >= 0; i--) {
        if (!exclude.has(display[i])) { dropIdx = i; break; }
      }
      if (dropIdx >= 0) {
        display.splice(dropIdx, 1);
        display.push("ヤスミン");
        swapApplied = true;
      }
    }
    /* 豪鬼入れ替え（§37・2026-12-24裁定）：dan Q1=− ∧ Q2=+ の
       経路で、ヤスミン方式の指名入れ替えを行う。落下対象は
       本命・メインを除く最下位メンバー（§7.1の定義） */
    let akumaSwap = false;
    const danAns = answers.dan || [];
    if (plan.indexOf("dan") >= 0 && danAns[0] === -1 && danAns[1] === 1 &&
        display.indexOf("豪鬼") < 0 && !opts.skipSwap) {
      const exclude = new Set([st.honmei]);
      if (opts.mainChar) exclude.add(opts.mainChar);
      let dropIdx = -1;
      for (let i = display.length - 1; i >= 0; i--) {
        if (!exclude.has(display[i])) { dropIdx = i; break; }
      }
      if (dropIdx >= 0) {
        display.splice(dropIdx, 1);
        display.push("豪鬼");
        akumaSwap = true;
      }
    }
    /* 指名入れ替えの共通処理（落下対象は本命・メインを除く
       最下位メンバー、§7.1の定義） */
    const doSwap = function (char) {
      if (display.indexOf(char) >= 0 || opts.skipSwap) return false;
      const exclude = new Set([st.honmei]);
      if (opts.mainChar) exclude.add(opts.mainChar);
      for (let i = display.length - 1; i >= 0; i--) {
        if (!exclude.has(display[i])) {
          display.splice(i, 1);
          display.push(char);
          return true;
        }
      }
      return false;
    };
    /* ジュリ入れ替え（§38・2026-12-24裁定）：fast Q1=− ∧
       Q2=+ ∧ Q3=+ の経路で、ヤスミン方式の指名入れ替えを行う */
    let juriSwap = false;
    if (plan.indexOf("fast") >= 0 && fastAns[0] === -1 && fastAns[1] === 1 &&
        fastAns[2] === 1) {
      juriSwap = doSwap("ジュリ");
    }
    /* ディージェイ入れ替え（§38・2026-12-24裁定）：fast
       Q1=− ∧ Q2=− ∧ Q4=+ の経路で指名入れ替えを行う */
    let djSwap = false;
    if (plan.indexOf("fast") >= 0 && fastAns[0] === -1 && fastAns[1] === -1 &&
        fastAns[3] === 1) {
      djSwap = doSwap("ディージェイ");
    }
    /* ルーク入れ替え（§38・2026-12-24裁定）：静的1位がケンの
       タイプで tosshin Q1=− ∧ Q2=− ∧ Q3=+ の経路で指名
       入れ替えを行う */
    let lukeSwap = false;
    const tosshinAns = answers.tosshin || [];
    if (plan.indexOf("tosshin") >= 0 && st.first === "ケン" &&
        tosshinAns[0] === -1 && tosshinAns[1] === -1 && tosshinAns[2] === 1) {
      lukeSwap = doSwap("ルーク");
    }
    return { display, ranking: fr.ranked, bonus, anyBonus: true, swapApplied,
             akumaSwap, juriSwap, lukeSwap, djSwap,
             capFired: fr.capFired, expPool, usedAnswers };
  }

  /* ---------- 矯正（§8） ---------- */
  function corrApplyBonus(st, bonus, qi, side) {
    const nb = Object.assign({}, bonus);
    if (side === 0) return nb;
    for (const c of st.pool) {
      if (DATA.lean[c][qi] === side) nb[c] = (nb[c] || 0) + st.uPrime;
    }
    return nb;
  }
  /* §8.3 優先順位型の選択。戻り値は質問インデックス 0..5、無ければ null */
  function corrSelect(st, main, state) {
    const cur = finalRanking(st.pool, st.S, state.bonus, st.honmei).ranked;
    const curTop = new Set(cur.slice(0, 3));
    const curPos = {};
    cur.forEach((c, i) => { curPos[c] = i; });
    let best = null;
    for (let qi = 0; qi < 6; qi++) {
      if (state.used.indexOf(qi) >= 0) continue;
      let live = false, reach = false, movement = 0;
      for (const side of [1, -1]) {
        const nb = corrApplyBonus(st, state.bonus, qi, side);
        const r = finalRanking(st.pool, st.S, nb, st.honmei).ranked;
        const top = new Set(r.slice(0, 3));
        let same = top.size === curTop.size;
        if (same) for (const c of top) if (!curTop.has(c)) { same = false; break; }
        if (!same) live = true;
        if (r.slice(0, 3).indexOf(main) >= 0) reach = true;
        r.forEach((c, i) => { movement += Math.abs(i - curPos[c]); });
      }
      if (!live) continue;
      const cand = { qi, reach, movement };
      if (!best) best = cand;
      else if (cand.reach && !best.reach) best = cand;
      else if (cand.reach === best.reach && cand.movement > best.movement) best = cand;
    }
    return best ? best.qi : null;
  }

  /* ---------- 理由文（reason-generator-v1.py の assemble/fit_length 移植） ---------- */
  function matchedTags(vec, char) {
    const sims = {};
    for (const t of DATA.charTags[char]) sims[t] = cosine(vec, DATA.tagSig[t]);
    const pos = DATA.charTags[char].filter(t => sims[t] > 0)
      .sort((a, b) => sims[b] - sims[a]);
    let best = null, bestV = -Infinity;
    for (const t of DATA.charTags[char]) {
      if (sims[t] > bestV) { bestV = sims[t]; best = t; }
    }
    return { pos, best, sims };
  }
  function assemble(slot, label, char, vec, useExtra) {
    const m = DATA.charMaterial[char];
    const pref = prefPhrase(vec);
    let body;
    if (label === "同率") {
      /* 同率専用文型（2026-12-24裁定・項目22観点4）：同率1位の
         2人は最上級（「最も近い」）を使わず、相方との差を
         主張しない同じ文型で揃える（量産方法 §3.5） */
      body = m.mech + "戦い方が、あなたの好みに近い形です。" +
             m.fun + "が、" + pref + "あなたに合っています。";
    } else if (slot === 1) {
      body = m.mech + "戦い方が、あなたの好みに最も近い形です。" +
             m.fun + "が、" + pref + "あなたに合っています。";
    } else if (slot === 2 && label === "僅差") {
      body = "同じ好みを、" + m.alt + "で満たす候補です。" + m.extra + "。" +
             pref + "あなたには、" + m.fun + "が楽しめそうです。";
    } else if (slot === 2) {
      body = "違う方向ですが、" + m.alt + "が相性のよい候補です。" + m.extra + "。" +
             pref + "あなたには、" + m.fun + "が合います。";
    } else if (slot === 3 && label === "意外な適性") {
      const mt = matchedTags(vec, char);
      body = "意外な適性として挙がる候補です。好みの方向は違っても、" + mt.best +
             "の持ち味が刺さり、" + m.alt + "が受け皿になっています。" +
             pref + "あなたには、" + m.fun + "も楽しめそうです。";
    } else {
      body = "次に近い候補です。" + m.mech + "型で、" + pref + "好みに応え、" +
             m.alt + "が持ち味になります。" + m.fun + "も楽しめるはずです。";
    }
    if (useExtra) body += m.extra + "。";
    return body;
  }
  function fitLength(slot, label, char, vec) {
    const body = assemble(slot, label, char, vec, false);
    if (body.length < 80 && (body.split("。").length - 1) <= 2) {
      const body2 = assemble(slot, label, char, vec, true);
      if (body2.length <= 130) return body2;
      return body;
    }
    return body;
  }
  function makeEntry(st, char, slot, label, extraLine) {
    return { char, slot, label, text: fitLength(Math.min(slot, 3), label, char, st.vec),
             extraLine: extraLine || null, tieDisplay: false };
  }
  function staticEntries(st) {
    const aDiff = st.aScore[st.second] - st.aScore[st.first];
    const label2 = aDiff >= -0.05 ? "僅差" : "差大";
    const label3 = st.relaxed ? "次に近い候補"
      : (st.thirdSide === "道具が刺さる" ? "意外な適性" : "次に近い候補");
    const tie12 = tiePartner(st.first) === st.second &&
      Math.abs(st.aScore[st.first] - st.aScore[st.second]) < 1e-9 &&
      Math.abs(st.mScore[st.first] - st.mScore[st.second]) < 1e-9;
    let e1 = makeEntry(st, st.first, 1, "最適合");
    let e2 = makeEntry(st, st.second, 2, label2);
    const e3 = makeEntry(st, st.third, 3, label3);
    if (tie12) {
      /* 同率1位の2人は同率専用文型で揃える（項目22観点4裁定） */
      e1 = makeEntry(st, st.first, 1, "同率");
      e1.slot = "同率1位"; e1.tieDisplay = true;
      e2 = makeEntry(st, st.second, 2, "同率");
      e2.slot = "同率1位"; e2.tieDisplay = true;
    }
    return [e1, e2, e3];
  }
  /* 最終集合の位置で組み直す（矯正・同点回答・散らし新規入りの共通） */
  function entryAtPosition(st, char, pos, display, extraLine) {
    let label;
    if (pos === 1) label = "最適合";
    else if (pos === 2) {
      label = (st.aScore[char] - st.aScore[display[0]]) >= -0.05 ? "僅差" : "差大";
    } else {
      label = (char === st.third && st.thirdSide === "道具が刺さる" && !st.relaxed)
        ? "意外な適性" : "次に近い候補";
    }
    const e = makeEntry(st, char, Math.min(pos, 3), label, extraLine);
    e.slot = pos;
    return e;
  }
  /* 帰属（§10.3）：寄与最大→除くと順位が下がる→後に答えた回答。
     answers: [{key, side, core, targets}]、効きの判定は removalFn(char, answerIndex) */
  function attributeAnswer(answers, char, isInWithout) {
    const contribs = [];
    answers.forEach((a, i) => {
      if (a.side !== 0 && a.targets.indexOf(char) >= 0) contribs.push(i);
    });
    if (!contribs.length) return null;
    for (let k = contribs.length - 1; k >= 0; k--) {
      if (isInWithout(contribs[k])) return answers[contribs[k]];
    }
    return answers[contribs[contribs.length - 1]];
  }

  return {
    DATA, computeStatic, branchOf, finalRanking, corrDisplayTop3,
    planDispersion, applyDispersion,
    corrApplyBonus, corrSelect, staticEntries, entryAtPosition, makeEntry,
    matchedTags, prefPhrase, attributeAnswer, expandList, treeTriggered
  };
}

/* ============================================================
   セッション評価（状態遷移は §5・§8.5。回答ログから全体を
   再計算するイベントソース方式で、戻る・共有リプレイを
   同じ経路で扱う）
   ============================================================ */
const BRANCH_LABELS = {
  "top3": "TOP3一致", "out": "プール圏外",
  "question": "質問経由", "nomain": "メインなし"
};
const SIDE_CHAR = { "1": "p", "-1": "m", "0": "z" };
const CHAR_SIDE = { "p": 1, "m": -1, "z": 0 };

function questionView(kind, def, qi) {
  if (kind === "corr") {
    const q = CORR_QUESTIONS[qi];
    return { text: q.text, plusLabel: q.plus, minusLabel: q.minus, neutralLabel: NEUTRAL_LABEL };
  }
  if (kind === "tie") {
    return { text: def.text, plusLabel: def.plus.label, minusLabel: def.minus.label, neutralLabel: NEUTRAL_LABEL };
  }
  const q = def.questions[qi];
  return { text: q.text, plusLabel: q.plus.label, minusLabel: q.minus.label, neutralLabel: NEUTRAL_LABEL };
}
function tieInvolvement(ranking) {
  for (const p of TIE_PAIRS) {
    const pa = ranking.indexOf(p.members[0]);
    const pb = ranking.indexOf(p.members[1]);
    if (pa < 0 || pb < 0) continue;
    const p1 = Math.min(pa, pb), p2 = Math.max(pa, pb);
    if (p1 === 0 && p2 === 1) return { pair: p, kind: "top" };
    if (p1 === 2 && p2 === 3) return { pair: p, kind: "straddle" };
    if (p1 === 1 && p2 === 2) return { pair: p, kind: "mid" };
  }
  return null;
}

function createEvaluator(E) {
  const DATA = E.DATA;

  function evaluate(input, log, flags) {
    flags = flags || {};
    const st = E.computeStatic(input.number, input.star);
    const main = input.main || null;
    const branch = E.branchOf(st, main);
    const plan = E.planDispersion(st);
    const dispLog = log.filter(e => e.kind === "disp");
    const corrLog = log.filter(e => e.kind === "corr");
    const tieLog = log.filter(e => e.kind === "tie");
    let pending = null;

    /* ---- 散らしの消費 ---- */
    const dispAnswers = {};
    let di = 0, dispComplete = true;
    for (const tid of plan) {
      const tree = TREES[tid];
      const ans = [];
      let qi = 0;
      while (true) {
        if (qi >= tree.questions.length) break;
        if (tid === "qf" && qi === 1 && ans[0] !== 0) break;
        /* 条件付き質問（§38）：askIf が偽の質問は出さず、
           回答配列には null を置いて読み飛ばす（ログは消費しない） */
        const qdef = tree.questions[qi];
        if (qdef.askIf && !qdef.askIf(ans, st)) { ans.push(null); qi++; continue; }
        const e = dispLog[di];
        if (!e || e.tree !== tid || e.q !== qi) {
          if (input.mode === "live" && !pending) {
            pending = { kind: "disp", tree: tid, qIndex: qi, question: questionView("disp", tree, qi) };
            dispComplete = false;
          }
          /* リプレイで回答が尽きたら、その時点までの回答で確定扱い */
          break;
        }
        ans.push(e.side); di++;
        qi++;
        if (tid === "qf" && qi === 1 && e.side !== 0) break;
      }
      dispAnswers[tid] = ans;
    }
    let dispAsked = 0;
    for (const tid of plan) {
      if (tid === "qf") dispAsked += (dispAnswers.qf && dispAnswers.qf.length) ? 2 : 0;
      else dispAsked += (dispAnswers[tid] || []).filter(s => s !== null).length;
    }
    const disp = E.applyDispersion(st, plan, dispAnswers, { mainChar: main });
    let display = disp.display.slice();
    let swapApplied = disp.swapApplied;
    let akumaSwap = disp.akumaSwap;
    let juriSwap = disp.juriSwap;
    let lukeSwap = disp.lukeSwap;
    let djSwap = disp.djSwap;
    let basisRanking = disp.ranking || st.mOrder;
    /* 同点追加枠が立つ場合は入れ替えを行わない（§9.2）。
       判定は入れ替え前の最終順位で行う */
    if (swapApplied) {
      const inv0 = tieInvolvement(basisRanking);
      if (inv0 && inv0.kind === "straddle") {
        display = basisRanking.slice(0, 3);
        swapApplied = false;
      }
    }
    if (akumaSwap) {
      const inv0 = tieInvolvement(basisRanking);
      if (inv0 && inv0.kind === "straddle") {
        display = basisRanking.slice(0, 3);
        akumaSwap = false;
      }
    }
    if (juriSwap) {
      const inv0 = tieInvolvement(basisRanking);
      if (inv0 && inv0.kind === "straddle") {
        display = basisRanking.slice(0, 3);
        juriSwap = false;
      }
    }
    if (lukeSwap) {
      const inv0 = tieInvolvement(basisRanking);
      if (inv0 && inv0.kind === "straddle") {
        display = basisRanking.slice(0, 3);
        lukeSwap = false;
      }
    }
    if (djSwap) {
      const inv0 = tieInvolvement(basisRanking);
      if (inv0 && inv0.kind === "straddle") {
        display = basisRanking.slice(0, 3);
        djSwap = false;
      }
    }
    let capFired = disp.capFired;
    /* 分岐(c) の表示合成の土台＝散らし＋入れ替え後の表示
       （§8.4・付録A項目44の裁定） */
    const dispBase = display.slice();

    /* ---- 矯正 ---- */
    let corr = null;
    const forceCorr = input.forceCorr || null;
    const caseABlocked = (main === "ヤスミン" && swapApplied);
    if (branch === "question" && !caseABlocked && dispComplete) {
      const state = { bonus: {}, used: [], neutrals: 0, asked: 0 };
      const answersUsed = [];
      let ci = 0, endReason = null, corrPending = null;
      while (true) {
        if (state.neutrals >= 2) { endReason = "neutral2"; break; }
        if (state.asked >= 2) { endReason = "two"; break; }
        const q = forceCorr
          ? (ci < forceCorr.length ? forceCorr[ci] : null)
          : E.corrSelect(st, main, state);
        if (q === null) { endReason = forceCorr ? "forcedEnd" : "nolive"; break; }
        const e = corrLog[ci];
        if (!e) {
          if (flags.corrFinishedEarly) { endReason = "finish"; }
          else if (input.mode === "live") {
            corrPending = { kind: "corr", qIndex: q, question: questionView("corr", null, q) };
            endReason = "asking";
          } else { endReason = "exhausted"; }
          break;
        }
        if (e.q !== q) { endReason = "exhausted"; break; }
        state.bonus = E.corrApplyBonus(st, state.bonus, q, e.side);
        state.used.push(q);
        state.asked++;
        if (e.side === 0) state.neutrals++;
        answersUsed.push({ qi: q, side: e.side });
        ci++;
      }
      const applyCaseD = function (dispList) {
        if (!swapApplied || dispList.indexOf("ヤスミン") >= 0) return dispList;
        const out = dispList.slice();
        for (let i = out.length - 1; i >= 0; i--) {
          if (out[i] !== st.honmei && out[i] !== main) {
            out.splice(i, 1);
            out.push("ヤスミン");
            return out;
          }
        }
        return dispList;
      };
      const applyAkumaCaseD = function (dispList) {
        if (!akumaSwap || dispList.indexOf("豪鬼") >= 0) return dispList;
        const out = dispList.slice();
        for (let i = out.length - 1; i >= 0; i--) {
          if (out[i] !== st.honmei && out[i] !== main) {
            out.splice(i, 1);
            out.push("豪鬼");
            return out;
          }
        }
        return dispList;
      };
      const applySwapCaseD = function (flag, char) {
        return function (dispList) {
          if (!flag || dispList.indexOf(char) >= 0) return dispList;
          const out = dispList.slice();
          for (let i = out.length - 1; i >= 0; i--) {
            if (out[i] !== st.honmei && out[i] !== main) {
              out.splice(i, 1);
              out.push(char);
              return out;
            }
          }
          return dispList;
        };
      };
      const applyJuriCaseD = applySwapCaseD(juriSwap, "ジュリ");
      const applyDjCaseD = applySwapCaseD(djSwap, "ディージェイ");
      const applyLukeCaseD = applySwapCaseD(lukeSwap, "ルーク");
      const applyAllSwaps = function (dispList) {
        return applyLukeCaseD(applyDjCaseD(applyJuriCaseD(
          applyAkumaCaseD(applyCaseD(dispList)))));
      };
      let fr = E.finalRanking(st.pool, st.S, state.bonus, st.honmei);
      let corrDisplay = applyAllSwaps(E.corrDisplayTop3(fr.ranked, state.bonus, dispBase));
      let thirdOffer = false, thirdApplied = false, thirdDiff = null, thirdPending = null;
      /* 質問予算（全体で最大5問・§38）：散らしが3問使った
         経路では、矯正の任意3問目を出さない */
      if (endReason === "two" && state.neutrals <= 1 &&
          dispAsked + state.asked + 1 <= 5) {
        const q3 = forceCorr
          ? (ci < forceCorr.length ? forceCorr[ci] : null)
          : E.corrSelect(st, main, state);
        if (q3 !== null) {
          thirdOffer = true;
          /* ログに3件目の矯正回答が既にある場合（共有URLのリプレイ等）も
             3問目を受けたものとして消費する */
          const thirdTakenEff = flags.thirdTaken || ci < corrLog.length;
          if (thirdTakenEff) {
            const e = corrLog[ci];
            if (!e) {
              if (input.mode === "live") {
                thirdPending = { kind: "corrThird", qIndex: q3, question: questionView("corr", null, q3) };
              }
            } else if (e.q === q3) {
              const before = corrDisplay.slice();
              state.bonus = E.corrApplyBonus(st, state.bonus, q3, e.side);
              state.used.push(q3);
              state.asked++;
              if (e.side === 0) state.neutrals++;
              answersUsed.push({ qi: q3, side: e.side });
              ci++;
              thirdApplied = true;
              fr = E.finalRanking(st.pool, st.S, state.bonus, st.honmei);
              corrDisplay = applyAllSwaps(E.corrDisplayTop3(fr.ranked, state.bonus, dispBase));
              const inChar = corrDisplay.find(c => before.indexOf(c) < 0);
              if (inChar) {
                thirdDiff = { kind: "set", inChar, inPos: corrDisplay.indexOf(inChar) + 1,
                              outChar: before.find(c => corrDisplay.indexOf(c) < 0) };
              } else if (before.join("") !== corrDisplay.join("")) {
                thirdDiff = { kind: "order" };
              } else {
                thirdDiff = { kind: "none" };
              }
            }
          }
        }
      }
      if (fr.capFired) capFired = true;
      corr = { state, answersUsed, endReason, ranking: fr.ranked, display: corrDisplay,
               thirdOffer, thirdApplied, thirdDiff,
               zeroQuestion: endReason === "nolive" && state.asked === 0 };
      if (corrPending) pending = corrPending;
      if (thirdPending) pending = thirdPending;
      if (!pending) {
        display = corrDisplay.slice();
        basisRanking = fr.ranked;
      }
    }
    const corrAsked = corr ? corr.state.asked : 0;
    const totalAsked = dispAsked + corrAsked;

    /* ---- 同点ペア（§9） ---- */
    let tieOutcome = null, tieDisplayKind = null, tiePending = null;
    const thirdAwaiting = corr && corr.thirdOffer && !corr.thirdApplied && !flags.thirdTaken;
    if (!pending && !input.forTest) {
      let inv = tieInvolvement(basisRanking);
      if (!inv || inv.kind === "mid") {
        /* 静的に同率1位だったペアは、散らしで分離されても
           同点質問による決着の場面を残す（2026-12-24裁定・
           設計メモ§37）。静的順位でも同点判定を行う */
        const sinv = tieInvolvement(st.mOrder);
        if (sinv && sinv.kind === "top") inv = sinv;
      }
      if (inv && (inv.kind === "top" || inv.kind === "straddle")) {
        const te = tieLog.find(e => e.pair === inv.pair.id);
        if (te && te.side !== 0) {
          const winner = te.side > 0 ? inv.pair.plus.char : inv.pair.minus.char;
          const loser = winner === inv.pair.members[0] ? inv.pair.members[1] : inv.pair.members[0];
          tieOutcome = { pair: inv.pair, kind: inv.kind, winner, loser,
                         optionLabel: te.side > 0 ? inv.pair.plus.label : inv.pair.minus.label };
          if (inv.kind === "top") {
            const rest = display.filter(c => c !== winner && c !== loser);
            display = [winner, loser].concat(rest).slice(0, 3);
            if (rest.indexOf(st.honmei) >= 0 &&
                display.indexOf(st.honmei) < 0) {
              /* 本命キャップの維持（§38）：再構成の slice で
                 本命が押し出される場合は3位を本命に譲る
                 （落下対象から本命を除外する§7.1の定義と同型。
                 §38の新質問で本命が rest の末尾に回る経路が
                 生じたための整合措置） */
              display = [winner, loser, st.honmei];
            }
            if (swapApplied && display.indexOf("ヤスミン") !== 2) {
              /* 入れ替えの3位固定は同点ステージでも後処理として
                 持ち越す（§7.2・2026-12-24裁定、設計メモ §30）。
                 再構成でヤスミンが落ちた場合は3位に戻す。
                 押し出されるのは3位のメンバーで、勝者・敗者の
                 位置は動かさない。ただし押し出されるメンバーが
                 本命・メインの場合は持ち越しを発動しない
                 （§7.1の落下対象の定義を同点ステージにも適用。
                 2026-12-24裁定、設計メモ§37） */
              const rest = display.filter(c => c !== "ヤスミン");
              if (rest[2] === st.honmei || (main && rest[2] === main)) {
                swapApplied = false;
              } else {
                display = rest;
                display.splice(2, 0, "ヤスミン");
                display = display.slice(0, 3);
              }
            }
            if (akumaSwap && display.indexOf("豪鬼") !== 2) {
              /* 豪鬼入れ替えの3位固定の持ち越し（ヤスミンと同型。
                 落下対象から本命・メインを除外する） */
              const rest = display.filter(c => c !== "豪鬼");
              if (rest[2] === st.honmei || (main && rest[2] === main)) {
                akumaSwap = false;
              } else {
                display = rest;
                display.splice(2, 0, "豪鬼");
                display = display.slice(0, 3);
              }
            }
            /* ジュリ・ディージェイ・ルーク入れ替えの3位固定の
               持ち越し（同型。落下対象から本命・メインを除外） */
            const carrySwap = function (flag, char) {
              if (!flag || display.indexOf(char) === 2) return flag;
              const rest = display.filter(c => c !== char);
              if (rest[2] === st.honmei || (main && rest[2] === main)) return false;
              display = rest;
              display.splice(2, 0, char);
              display = display.slice(0, 3);
              return true;
            };
            juriSwap = carrySwap(juriSwap, "ジュリ");
            djSwap = carrySwap(djSwap, "ディージェイ");
            lukeSwap = carrySwap(lukeSwap, "ルーク");
          } else if (loser === st.honmei || (main && loser === main)) {
            /* 境界スロットの保持者が本命・メインで、質問に
               敗れた場合：落下対象からは除外する（§7.1の
               定義を同点ステージのスロット競合にも適用。
               2026-12-24裁定、設計メモ§37）。質問の効果は
               抑止され、表示は散らし結果のままになる */
            tieOutcome = null;
          } else {
            display = display.filter(c => c !== loser);
            if (display.indexOf(winner) < 0) display.splice(2, 0, winner);
            display = display.slice(0, 3);
          }
        } else if (te || input.mode !== "live" || thirdAwaiting || totalAsked + 1 > 5) {
          tieDisplayKind = inv.kind;
          if (inv.kind === "straddle") {
            const partner = basisRanking[3];
            if (display.indexOf(partner) < 0) display.push(partner);
          }
        } else {
          tiePending = { kind: "tie", pair: inv.pair, question: questionView("tie", inv.pair, 0) };
        }
      }
    }
    if (tiePending) pending = tiePending;

    /* ---- 理由文の組み立て ---- */
    const entries = assembleReasons(st, {
      display, main, swapApplied, akumaSwap, juriSwap, lukeSwap, djSwap,
      corr, disp, tieOutcome, tieDisplayKind, plan, dispAnswers,
      dispBase
    });
    /* 表示ラベル（順位・同率・最も相性のいいキャラ） */
    const displayEntries = display.map((char, i) => {
      const e = entries.find(x => x.char === char) ||
        E.entryAtPosition(st, char, i + 1, display);
      let rankText = (i + 1) + "位";
      let isTop = i === 0;
      let tie = false;
      if (tieDisplayKind === "top" && tiePartner(char) && i <= 1 &&
          display.indexOf(tiePartner(char)) >= 0 && display.indexOf(tiePartner(char)) <= 1) {
        rankText = "同率1位"; isTop = true; tie = true;
      } else if (tieDisplayKind === "straddle" && tiePartner(char) &&
                 display.indexOf(tiePartner(char)) >= 2 && i >= 2) {
        rankText = "3位（同点）"; isTop = false; tie = true;
      }
      return { char, position: i + 1, rankText, isTop, tie, entry: e };
    });

    /* ---- フェーズと記録 ---- */
    let phase = "result";
    if (pending) phase = "question";
    else if (thirdAwaiting) phase = "thirdOffer";
    const answersSummary = buildAnswersSummary(log, dispAnswers, plan);
    const mainRep = main ? mainReport(st, main, display, corr) : null;
    const interventions = [];
    if (disp.anyBonus) interventions.push("散らし");
    if (swapApplied) interventions.push("入れ替え");
    if (akumaSwap) interventions.push("豪鬼入れ替え");
    if (juriSwap) interventions.push("ジュリ入れ替え");
    if (lukeSwap) interventions.push("ルーク入れ替え");
    if (djSwap) interventions.push("ディージェイ入れ替え");
    if (corr && corr.answersUsed.some(a => a.side !== 0)) interventions.push("矯正");
    if (tieOutcome) interventions.push("同点ペア質問");
    if (capFired) interventions.push("本命キャップ");
    if (st.starNumber) interventions.push("九星加算");
    const payload = {
      typeNumber: st.number, color: st.color, animal: st.animal,
      honmeiStar: st.starName || "", branch: BRANCH_LABELS[branch] || branch,
      answers: answersSummary, top3: display.slice(),
      mainChar: main || "", mainRank: mainRep ? mainRep.short : "",
      interventions, materialVersion: MATERIAL_VERSION,
      tie: !!(tieOutcome || tieDisplayKind), fourBody: display.length === 4
    };
    return {
      st, branch, plan, pending, phase, display, displayEntries,
      corr, disp: { anyBonus: disp.anyBonus, swapApplied, akumaSwap, juriSwap, lukeSwap, djSwap,
                    bonus: disp.bonus, usedAnswers: disp.usedAnswers },
      tieOutcome, tieDisplayKind, capFired,
      zeroQuestionNote: !!(corr && corr.zeroQuestion),
      thirdDiff: corr ? corr.thirdDiff : null,
      recordReady: phase === "result" && input.mode === "live",
      payload, mainReport: mainRep,
      shareTokens: buildTokens(log), totalAsked
    };
  }

  /* 理由文組み立て（reason-generator-v1.py の経路別構成を移植） */
  function assembleReasons(st, ctx) {
    const display = ctx.display;
    const sEntries = E.staticEntries(st);
    const staticByChar = {};
    sEntries.forEach(e => { staticByChar[e.char] = e; });
    const corrRan = !!ctx.corr;
    const out = [];
    const dispAttrAnswers = (ctx.disp.usedAnswers || []).map(a => ({
      side: a.side, core: a.core,
      targets: (TREES[a.tree].questions[a.qIndex][a.side > 0 ? "plus" : "minus"]).targets,
      _key: a
    }));
    for (let i = 0; i < display.length; i++) {
      const char = display[i];
      const pos = i + 1;
      if (char === "ヤスミン" && ctx.swapApplied) {
        out.push({ char, slot: 3, label: "入れ替え専用文面", text: DATA.yasminSwapText,
                   extraLine: null, tieDisplay: false, swap: true });
        continue;
      }
      if (char === "豪鬼" && ctx.akumaSwap) {
        out.push({ char, slot: 3, label: "入れ替え専用文面", text: DATA.akumaSwapText,
                   extraLine: null, tieDisplay: false, swap: true });
        continue;
      }
      if (char === "ジュリ" && ctx.juriSwap) {
        out.push({ char, slot: 3, label: "入れ替え専用文面", text: DATA.juriSwapText,
                   extraLine: null, tieDisplay: false, swap: true });
        continue;
      }
      if (char === "ルーク" && ctx.lukeSwap) {
        out.push({ char, slot: 3, label: "入れ替え専用文面", text: DATA.lukeSwapText,
                   extraLine: null, tieDisplay: false, swap: true });
        continue;
      }
      if (char === "ディージェイ" && ctx.djSwap) {
        out.push({ char, slot: 3, label: "入れ替え専用文面", text: DATA.djSwapText,
                   extraLine: null, tieDisplay: false, swap: true });
        continue;
      }
      if (ctx.tieDisplayKind === "top" && pos <= 2 && tiePartner(char) &&
          display.indexOf(tiePartner(char)) >= 0 &&
          display.indexOf(tiePartner(char)) <= 1) {
        /* 同率1位の表示では、組み立て経路によらず同率専用文型で
           揃える（2026-12-24裁定・項目22観点4） */
        const te2 = E.makeEntry(st, char, pos, "同率");
        te2.slot = "同率1位"; te2.tieDisplay = true;
        out.push(te2);
        continue;
      }
      if (ctx.tieOutcome && char === ctx.tieOutcome.winner) {
        const e = E.entryAtPosition(st, char, ctx.tieOutcome.kind === "top" ? 1 : 3, display);
        e.extraLine = "『" + ctx.tieOutcome.optionLabel + "』という回答から、" +
          (ctx.tieOutcome.kind === "top" ? "1位" : "3位") + "に置かれました";
        e.slot = ctx.tieOutcome.kind === "top" ? 1 : 3;
        out.push(e);
        continue;
      }
      if (ctx.tieOutcome && char === ctx.tieOutcome.loser && ctx.tieOutcome.kind === "top") {
        const e = E.entryAtPosition(st, char, 2, display);
        out.push(e);
        continue;
      }
      if (corrRan) {
        let extra = null;
        if (char === ctx.main && st.top3.indexOf(char) < 0) {
          extra = correctionExtraLine(st, ctx);
        }
        out.push(E.entryAtPosition(st, char, pos, display, extra));
        continue;
      }
      if ((ctx.disp.anyBonus || ctx.swapApplied) && !corrRan) {
        const sEntry = staticByChar[char];
        const staticPos = st.top3.indexOf(char);
        if (sEntry && staticPos >= 0 && (staticPos + 1 === pos ||
            (typeof sEntry.slot === "string" && pos <= 2))) {
          const e = Object.assign({}, sEntry);
          out.push(e);
          continue;
        }
        /* 散らしで入った／上がったキャラは位置で組み直し、別行を付ける。
           ただし入れ替え経路ではジェネレータの構成どおり別行を付けない
           （§38で対象を全ての指名入れ替えに拡張：ヤスミン経路
           以外ではボーナスで入った同行キャラに別行が付いて
           ジェネレータと食い違っていた） */
        const e = E.entryAtPosition(st, char, pos, display);
        if (ctx.swapApplied || ctx.akumaSwap || ctx.juriSwap ||
            ctx.lukeSwap || ctx.djSwap) { out.push(e); continue; }
        if (staticPos < 0) {
          const cause = E.attributeAnswer(dispAttrAnswers, char, function (idx) {
            const minus = {};
            for (const tid of ctx.plan) minus[tid] = (ctx.dispAnswers[tid] || []).slice();
            const a = dispAttrAnswers[idx]._key;
            minus[a.tree] = minus[a.tree].map((s, q) => q === a.qIndex ? 0 : s);
            const d2 = E.applyDispersion(st, ctx.plan, minus, { skipSwap: true });
            return d2.display.indexOf(char) < 0;
          });
          if (cause) e.extraLine = "『" + cause.core + "』という回答から、候補に入りました";
        } else if (staticPos + 1 > pos) {
          const cause = E.attributeAnswer(dispAttrAnswers, char, function (idx) {
            const minus = {};
            for (const tid of ctx.plan) minus[tid] = (ctx.dispAnswers[tid] || []).slice();
            const a = dispAttrAnswers[idx]._key;
            minus[a.tree] = minus[a.tree].map((s, q) => q === a.qIndex ? 0 : s);
            const d2 = E.applyDispersion(st, ctx.plan, minus, { skipSwap: true });
            const p2 = d2.display.indexOf(char);
            return p2 < 0 || p2 + 1 > pos;
          });
          if (cause) e.extraLine = "「" + cause.core + "」という回答で上がってきました。";
        }
        out.push(e);
        continue;
      }
      const e = staticByChar[char];
      if (e) { out.push(Object.assign({}, e)); continue; }
      out.push(E.entryAtPosition(st, char, pos, display));
    }
    return out;
  }
  function correctionExtraLine(st, ctx) {
    const main = ctx.main;
    const answers = ctx.corr.answersUsed.map(a => ({
      qi: a.qi, side: a.side,
      core: DATA.correctionCores["Q" + (a.qi + 1)][a.side > 0 ? 0 : 1],
      targets: st.pool.filter(c => DATA.lean[c][a.qi] === a.side)
    }));
    const bonus = ctx.corr.state.bonus;
    /* 帰属判定も表示合成と同じ土台（散らし＋入れ替え後の
       表示）で組み立てる（付録A項目44） */
    const base = ctx.dispBase || st.top3;
    const cause = E.attributeAnswer(answers, main, function (idx) {
      const nb = Object.assign({}, bonus);
      nb[main] = (nb[main] || 0) - st.uPrime;
      const r = E.finalRanking(st.pool, st.S, nb, st.honmei).ranked;
      return E.corrDisplayTop3(r, nb, base).indexOf(main) < 0;
    });
    if (!cause) return null;
    return "『" + cause.core + "』という回答から、候補に入りました";
  }

  function buildAnswersSummary(log, dispAnswers, plan) {
    if (!log.length) return "（質問なし）";
    const parts = [];
    for (const e of log) {
      if (e.kind === "disp") {
        const tree = TREES[e.tree];
        const q = tree.questions[e.q];
        const label = e.side === 0 ? NEUTRAL_LABEL : (e.side > 0 ? q.plus.label : q.minus.label);
        parts.push(tree.name + (e.q + 1) + "「" + label + "」");
      } else if (e.kind === "corr") {
        const q = CORR_QUESTIONS[e.q];
        const label = e.side === 0 ? NEUTRAL_LABEL : (e.side > 0 ? q.plus : q.minus);
        parts.push(q.id + "「" + label + "」");
      } else if (e.kind === "tie") {
        const p = TIE_PAIRS.find(x => x.id === e.pair);
        const label = e.side === 0 ? NEUTRAL_LABEL : (e.side > 0 ? p.plus.label : p.minus.label);
        parts.push("同点ペア「" + label + "」");
      }
    }
    return parts.join("／");
  }

  function mainReport(st, main, display, corr) {
    const dp = display.indexOf(main);
    const sp = st.top3.indexOf(main);
    const pp = st.pool.indexOf(main);
    if (main === st.honmei && dp === 0) {
      return { text: main + "は、この診断で最も相性のいいキャラ（占いの1位）です。ぴったり一致しました。",
               short: "本命と一致" };
    }
    if (main === st.honmei && dp > 0) {
      /* 本命一致でも表示位置が2・3位のときは、文面を表示位置に
         連動させる（2026-12-24裁定・項目22観点6）。「最も相性の
         いいキャラ」の名乗りは表示1位と二重にしない */
      return { text: main + "は、最終結果の" + (dp + 1) + "位でした。（占いの順位は1位でした）",
               short: "本命・最終" + (dp + 1) + "位" };
    }
    if (dp >= 0) {
      let s = main + "は、最終結果の" + (dp + 1) + "位でした。";
      if (sp >= 0 && sp !== dp) s += "（占いの順位は" + (sp + 1) + "位でした）";
      if (sp < 0) s += "（占いでは候補の6人に入っていて、好みの回答でTOP3に入りました）";
      return { text: s, short: "最終" + (dp + 1) + "位" };
    }
    if (sp >= 0) {
      return { text: main + "は占いでは" + (sp + 1) + "位でしたが、好みの回答を反映した最終結果ではTOP3の外でした。",
               short: "占い" + (sp + 1) + "位・最終TOP3外" };
    }
    if (pp >= 0) {
      return { text: main + "は、おすすめ候補の6人の中では" + (pp + 1) + "位で、TOP3には入りませんでした。",
               short: "候補" + (pp + 1) + "位" };
    }
    return { text: main + "は、今回の候補6人には入っていませんでした。戦い方の方向性（軸）では32人中" +
             st.ra[main] + "位、持ち味（タグ）では" + st.rt[main] + "位です。",
             short: "候補外（軸" + st.ra[main] + "位・タグ" + st.rt[main] + "位）" };
  }

  /* ---- 共有URLトークン ---- */
  function buildTokens(log) {
    const toks = [];
    for (const e of log) {
      if (e.kind === "disp") {
        toks.push(TREES[e.tree].code + (e.q + 1) + SIDE_CHAR[String(e.side)]);
      } else if (e.kind === "corr") {
        toks.push("Q" + (e.q + 1) + SIDE_CHAR[String(e.side)]);
      } else if (e.kind === "tie") {
        const p = TIE_PAIRS.find(x => x.id === e.pair);
        toks.push("T" + p.code + SIDE_CHAR[String(e.side)]);
      }
    }
    return toks.join(".");
  }
  function parseTokens(str) {
    if (!str) return [];
    const out = [];
    for (const tok of str.split(".")) {
      let m = tok.match(/^([FLRG SKW])([1-9])([pmz])$/);
      if (m) {
        const treeId = TREE_ORDER.find(id => TREES[id].code === m[1]);
        if (!treeId) return null;
        out.push({ kind: "disp", tree: treeId, q: Number(m[2]) - 1, side: CHAR_SIDE[m[3]] });
        continue;
      }
      m = tok.match(/^Q([1-6])([pmz])$/);
      if (m) { out.push({ kind: "corr", q: Number(m[1]) - 1, side: CHAR_SIDE[m[2]] }); continue; }
      m = tok.match(/^T([VH])([pmz])$/);
      if (m) {
        const p = TIE_PAIRS.find(x => x.code === m[1]);
        if (!p) return null;
        out.push({ kind: "tie", pair: p.id, side: CHAR_SIDE[m[2]] });
        continue;
      }
      return null;
    }
    return out;
  }

  /* ---- 詳細側（detail-content-v1.md §1.2・§4） ---- */
  function fortuneDetail(st, firstChar) {
    const t = DATA.types[st.number];
    const stem = DATA.stems[t.stem];
    const jun = DATA.juniun[t.juniun];
    const tsu = DATA.tsuhensei[t.tsuhensei];
    const parts = [];
    parts.push({ title: "日柱「" + t.kanshi + "」",
      text: "生まれた日の干支です。このタイプのまとめは「" + t.summary + "」です。" });
    parts.push({ title: "日干「" + t.stem + "」の性質",
      text: "日干は、その人の核になる気質を表します。「" + t.stem + "（" + stem.reading +
        "）」は五行では" + stem.gogyo + "、" + stem.yinyang + "の気で、象徴は「" + stem.symbol +
        "」です。" + stem.nature + "が核になります。強みは「" + stem.strengths +
        "」。弱み・出やすい面は「" + stem.weaknesses + "」です。" });
    parts.push({ title: "十二運「" + t.juniun + "」",
      text: "十二運は、日干の勢いがどの段階にあるかを表します。「" + t.juniun + "」は「" +
        jun.phaseImage + "」という段階で、勢いの強さは「" + jun.strengthClass +
        "」の部類に入ります。スト6に寄せて読むと、「" + jun.playReading +
        "」タイプです。なお、色は日干に、動物は十二運に対応します。あなたは日干が" + t.stem +
        "なので色は「" + st.color + "」、十二運が" + t.juniun + "なので動物は「" + st.animal +
        "」になります。" });
    parts.push({ title: "日支通変星「" + t.tsuhensei + "」",
      text: "通変星は、日干から見た日支（足元）との関係を星に置き換えたものです。あなたの場合は「" +
        t.tsuhensei + "」で、関係は「" + tsu.relation + "」（干支関係は「" + t.relation +
        "」）、核は「" + tsu.core + "」です。土台の傾向として「" + tsu.whenGood +
        "」という面があり、強く出すぎると「" + tsu.whenStrong + "」という面も出ます。" });
    const whyHead = t.why.split("。動物タグ")[0];
    parts.push({ title: "組み合わせ読み",
      text: t.profile + "（内訳：" + whyHead + "）" });
    if (st.starNumber) {
      const ks = DATA.kyusei[st.starNumber];
      let text = "九星気学の本命星は、生まれ年から出るもう一つの物差しです。読みは「" + ks.reading +
        "」、五行は" + ks.gogyo + "、象徴は「" + ks.symbol + "」、方位は" + ks.direction +
        "です。" + ks.nature + "が核で、強みは「" + ks.strengths + "」、弱みは「" + ks.weaknesses +
        "」です。スト6に寄せた読みは「" + ks.playReading + "」です。";
      if (firstChar) {
        const affTags = DATA.starAffinity[st.starName];
        const overlap = DATA.charTags[firstChar].filter(x => affTags.indexOf(x) >= 0);
        if (overlap.length) {
          text += "本命星（" + st.starName + "）の後押しは「" + overlap.join("」「") +
            "」という戦い方にあり、このキャラの戦い方と重なっているため、" +
            "その重なりの分だけ、総合の近さに小さなプラスが入っています。";
        }
      }
      parts.push({ title: "本命星「" + st.starName + "」", text });
    }
    return parts;
  }

  const AXIS_NAMES = ["攻守", "読み・反応", "玄人・素直"];
  const AXIS_WORDS = [["攻め寄り", "守り寄り"], ["読み寄り", "反応寄り"], ["玄人寄り", "素直寄り"]];
  function charDetailB(st, char, ctxB) {
    const ca = DATA.charAxis[char];
    const out = { pairNote: null, axisText: "", tagText: null, notes: [] };
    const partner = tiePartner(char);
    if (partner && ctxB.display.indexOf(partner) >= 0) {
      out.pairNote = partner + "とは占いの数値が完全に一致する同点ペアです。" +
        "違いは戦い方の仕組みの質にあります。";
    }
    const sents = [];
    for (let i = 0; i < 3; i++) {
      const v = st.vec[i];
      const tigerAxis = (st.animal === "虎" && i === 0);
      let tSide = 0;
      if (tigerAxis) tSide = v > 0 ? 1 : (v < 0 ? -1 : 0);
      else if (v >= 0.5) tSide = 1;
      else if (v <= -0.5) tSide = -1;
      let tw;
      if (tSide === 0) tw = "中間的";
      else {
        tw = AXIS_WORDS[i][tSide > 0 ? 0 : 1];
        if (Math.abs(v) >= 1.4) tw += "・強め";
      }
      const a = ca[i];
      const cSide = a >= 0.5 ? 1 : (a <= -0.5 ? -1 : 0);
      const cw = cSide === 0 ? "中間" : AXIS_WORDS[i][cSide > 0 ? 0 : 1];
      if (tSide !== 0 && tSide === cSide) {
        sents.push(AXIS_NAMES[i] + "では、あなたの好み（" + tw + "）と" + char +
          "の方向（" + cw + "）が合っています。");
      } else if (tSide !== 0 && cSide !== 0) {
        sents.push(AXIS_NAMES[i] + "では、あなたの好み（" + tw + "）に対して" + char +
          "は（" + cw + "）で、方向は逆です。");
      } else if (cSide === 0 && tSide !== 0) {
        sents.push(AXIS_NAMES[i] + "では、あなたの好み（" + tw + "）に対して" + char +
          "は中間に近く、大きなずれはありません。");
      } else if (tSide === 0 && cSide !== 0) {
        sents.push(AXIS_NAMES[i] + "では、あなたの好みは中間に近く、" + char +
          "の方向（" + cw + "）と大きなずれはありません。");
      } else {
        sents.push(AXIS_NAMES[i] + "では、どちらも中間に近く、大きなずれはありません。");
      }
      if (tigerAxis) {
        sents.push("なお、このタイプの攻守の寄りは色（" + st.color + "）の側から来ています。");
      }
    }
    out.axisText = sents.join("");
    const aff = st.tagAff[char];
    const tags = DATA.charTags[char].filter(t => aff[t] > 0)
      .sort((a, b) => aff[b] - aff[a]);
    if (tags.length) {
      let s = "持ち味では、「" + tags[0] + "」が" +
        (aff[tags[0]] >= 0.5 ? "最も強く" : "") + "響いています。" +
        TAG_READINGS[tags[0]] + "が、あなたの好みと響き合っています。";
      if (tags.length === 2) {
        s += "次いで「" + tags[1] + "」も響いており、" + TAG_READINGS[tags[1]] +
          "が好みと重なります。";
      } else if (tags.length >= 3) {
        s += "次いで" + tags.slice(1).map(t => "「" + t + "」（" + TAG_READINGS[t] + "）").join("、") +
          "も響いています。";
      }
      out.tagText = s;
    }
    /* 介入の接点（§4.4） */
    if (ctxB.surprise) {
      out.notes.push("好みの方向（軸）では32人中" + st.ra[char] + "位、持ち味（タグ）では" +
        st.rt[char] + "位と開きがあり、片側の強さで拾われています。");
    }
    if (ctxB.bonusNote) {
      let s = "好みの質問への回答で順位が上がりました。決め手になったのは『" +
        ctxB.bonusNote.core + "』という回答です。";
      if (st.u > 0 && ctxB.bonusNote.bonus > 0) {
        const times = Math.round((ctxB.bonusNote.bonus / st.u) * 10) / 10;
        s += "回答による後押しの大きさは、候補同士の間隔の目安（中央値）の約" + times + "倍分でした。";
      }
      out.notes.push(s);
    }
    if (ctxB.swap) {
      out.notes.push("このキャラは、2つの回答（『飛び道具も混ぜて翻弄したい』" +
        "『溜めて、ここぞで解放するのが好き』）が入れ替えの発動条件に合ったため、候補に加わりました。");
    }
    if (ctxB.akumaSwap) {
      out.notes.push("このキャラは、2つの回答（『万能な型で戦いたい』" +
        "『圧倒的な火力で押し切りたい』）が入れ替えの発動条件に合ったため、候補に加わりました。");
    }
    if (ctxB.juriSwap) {
      out.notes.push("このキャラは、2つの回答（『溜めて、ここぞで解放するのが好き』" +
        "『スピードとリーチと見た目で選びたい』）が入れ替えの発動条件に合ったため、候補に加わりました。");
    }
    if (ctxB.lukeSwap) {
      out.notes.push("このキャラは、2つの回答（『まっすぐ一直線に詰めて、勢いで押し切りたい』" +
        "『スーパースタンダードな型が好き』）が入れ替えの発動条件に合ったため、候補に加わりました。");
    }
    if (ctxB.djSwap) {
      out.notes.push("このキャラは、2つの回答（『フェイントやステップで相手の裏をかきたい』" +
        "『スピードとフェイントで翻弄したい』）が入れ替えの発動条件に合ったため、候補に加わりました。");
    }
    const det = DATA.charDetails[char];
    out.detail = det.detail;
    out.fun = det.fun;
    return out;
  }

  return { evaluate, fortuneDetail, charDetailB, buildTokens, parseTokens };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { createEngine, createEvaluator, dayPillarNumber, honmeiStarNumber, altStarNumber,
                     STAR_NAMES, TREES, TIE_PAIRS, CORR_QUESTIONS, NEUTRAL_LABEL,
                     MATERIAL_VERSION, TAG_READINGS, tiePartner, BRANCH_LABELS };
}
