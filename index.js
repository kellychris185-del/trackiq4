import { useState, useEffect, useRef, useCallback } from 'react';
import Head from 'next/head';

const BOX_COLORS = ["#e74c3c","#3498db","#f1c40f","#27ae60","#e67e22","#8e44ad","#ec407a","#00bcd4"];
const AU_TRACKS = ["Wentworth Park","The Meadows","Sandown Park","Albion Park","Angle Park","Cannington","Dapto","Richmond"];
const REFRESH_INTERVAL = 4 * 60 * 1000;

async function callClaude(system, user, useSearch = false) {
  const body = {
    model: 'claude-sonnet-4-20250514',
    max_tokens: 1000,
    system,
    messages: [{ role: 'user', content: user }],
  };
  if (useSearch) body.tools = [{ type: 'web_search_20250305', name: 'web_search' }];
  const r = await fetch('/api/claude', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const d = await r.json();
  return d.content?.filter(b => b.type === 'text').map(b => b.text).join('\n') || '';
}

function scoreDog(dog, w) {
  const parts = (dog.form || '3-3-3-3-3').split('-').slice(0, 5);
  const formScore = parts.reduce((a, r, i) => a + Math.max(0, (6 - parseInt(r || 4)) * 20) * Math.pow(0.85, i), 0) / 5;
  const wins = parts.filter(r => r === '1').length;
  const winRate = wins / parts.length * 100;
  const boxAdv = [14, 13, 12, 11, 11, 12, 10, 9][Math.min((dog.box || 1) - 1, 7)];
  const speedScore = Math.max(0, 100 - ((dog.bestTime || 30.5) - 29.3) * 18);
  const raw = formScore * (w.form / 100) + winRate * (w.winRate / 100) + boxAdv * (w.boxDraw / 100) + speedScore * (w.speed / 100);
  return Math.min(99, Math.max(1, Math.round(raw * 1.4)));
}

function calcProbs(dogs, w) {
  const scores = dogs.map(d => scoreDog(d, w));
  const total = scores.reduce((a, b) => a + b, 0);
  return dogs.map((d, i) => ({
    ...d,
    aiScore: scores[i],
    winProb: +((scores[i] / total) * 100).toFixed(1),
    fairOdds: +(total / scores[i]).toFixed(2),
    value: (total / scores[i]) < (d.odds * 0.88) ? 'VALUE' : (total / scores[i]) > (d.odds * 1.25) ? 'AVOID' : 'FAIR',
  }));
}

export default function Home() {
  const [tab, setTab] = useState('races');
  const [trackIdx, setTrackIdx] = useState(0);
  const [raceData, setRaceData] = useState(null);
  const [results, setResults] = useState([]);
  const [bets, setBets] = useState([]);
  const [weights, setWeights] = useState({ form: 40, winRate: 25, boxDraw: 15, speed: 20 });
  const [modelStats, setModelStats] = useState({ correct: 0, total: 0, accuracy: 0, roi: 0 });
  const [expandedRace, setExpandedRace] = useState(0);
  const [aiModal, setAiModal] = useState(null);
  const [betModal, setBetModal] = useState(null);
  const [notification, setNotification] = useState(null);
  const [status, setStatus] = useState('Initialising...');
  const [refreshing, setRefreshing] = useState(false);
  const [fetchingResults, setFetchingResults] = useState(false);
  const [ticker, setTicker] = useState([]);
  const [selDog, setSelDog] = useState(null);
  const [selType, setSelType] = useState('WIN');
  const [selStake, setSelStake] = useState('10');
  const timerRef = useRef(null);

  useEffect(() => {
    try {
      const w = localStorage.getItem('tiq_weights');
      const r = localStorage.getItem('tiq_results');
      const b = localStorage.getItem('tiq_bets');
      const m = localStorage.getItem('tiq_modelStats');
      if (w) setWeights(JSON.parse(w));
      if (r) setResults(JSON.parse(r));
      if (b) setBets(JSON.parse(b));
      if (m) setModelStats(JSON.parse(m));
    } catch (e) {}
  }, []);

  const notify = (msg, type = 'ok') => {
    setNotification({ msg, type });
    setTimeout(() => setNotification(null), 3000);
  };

  const fetchRaces = useCallback(async (track) => {
    setRefreshing(true);
    setStatus(`Searching live data for ${track}...`);
    const today = new Date().toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
    const sys = `You are a greyhound racing data extraction engine. Respond ONLY with valid JSON. Today is ${today} Australia.`;
    const prompt = `Search for today's greyhound racing at ${track} in Australia for ${today}.
Return ONLY this JSON (no other text):
{"track":"${track}","date":"${today}","races":[{"raceNum":1,"time":"7:03 PM","dist":520,"grade":"Grade 5","dogs":[{"box":1,"name":"Dog Name","trainer":"Trainer Name","form":"1-2-3-1-4","bestTime":29.84,"odds":3.50}]}]}
Use real Australian greyhound trainer names. Return ONLY JSON.`;
    try {
      const raw = await callClaude(sys, prompt, true);
      const clean = raw.replace(/```json|```/g, '').trim();
      const s = clean.indexOf('{'); const e = clean.lastIndexOf('}');
      const data = JSON.parse(clean.slice(s, e + 1));
      if (data?.races?.length > 0) {
        data.races = data.races.map(race => {
          const scored = calcProbs(race.dogs || [], weights);
          const top = [...scored].sort((a, b) => b.aiScore - a.aiScore)[0];
          return { ...race, dogs: scored, topPick: top };
        });
        setRaceData(data);
        setStatus(`Live — ${data.races.length} races loaded`);
        notify(`✓ ${data.races.length} races loaded for ${track}`);
      } else {
        setStatus('No data — retrying soon');
      }
    } catch (e) {
      setStatus('Fetch error — will retry');
    }
    setRefreshing(false);
  }, [weights]);

  const fetchResults = useCallback(async (track) => {
    setFetchingResults(true);
    setStatus(`Fetching results for ${track}...`);
    const today = new Date().toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' });
    const sys = `You are a greyhound racing results engine. Respond ONLY with valid JSON. Today is ${today} Australia.`;
    const prompt = `Search for most recent greyhound results from ${track} Australia.
Return ONLY: {"results":[{"raceNum":1,"winner":{"box":6,"name":"Dog Name","winTime":29.77},"dividends":{"win":3.20}}]}`;
    try {
      const raw = await callClaude(sys, prompt, true);
      const clean = raw.replace(/```json|```/g, '').trim();
      const s = clean.indexOf('{'); const e = clean.lastIndexOf('}');
      const data = JSON.parse(clean.slice(s, e + 1));
      if (data?.results?.length > 0) {
        const newResults = data.results.map(r => ({ ...r, track, id: `${track}-R${r.raceNum}`, fetchedAt: new Date().toISOString() }));
        const merged = [...newResults, ...results.filter(r => r.track !== track)];
        setResults(merged);
        localStorage.setItem('tiq_results', JSON.stringify(merged));
        setTicker(newResults.map(r => `${track} R${r.raceNum} → 🥇 Box ${r.winner?.box} ${r.winner?.name} @ $${r.dividends?.win || '—'}`));

        // AI learning
        if (raceData?.track === track) {
          let w = { ...weights };
          let correct = 0;
          newResults.forEach(result => {
            const race = raceData.races.find(r => r.raceNum === result.raceNum);
            if (!race?.topPick) return;
            if (race.topPick.box === result.winner?.box) correct++;
            else {
              const winner = race.dogs.find(d => d.box === result.winner?.box);
              if (winner?.form?.split('-')[0] === '1') w.form = Math.min(65, w.form + 1.5);
              if (result.winner?.box <= 2) w.boxDraw = Math.min(30, w.boxDraw + 1);
            }
          });
          const tot = Object.values(w).reduce((a, b) => a + b, 0);
          if (tot > 110) { const ratio = 100 / tot; Object.keys(w).forEach(k => w[k] = Math.round(w[k] * ratio)); }
          setWeights(w);
          localStorage.setItem('tiq_weights', JSON.stringify(w));

          const total = modelStats.total + newResults.length;
          const totalCorrect = modelStats.correct + correct;
          const accuracy = total > 0 ? +((totalCorrect / total) * 100).toFixed(1) : 0;
          const newStats = { correct: totalCorrect, total, accuracy, roi: +((accuracy / 100 * 2.9 - 1) * 100).toFixed(1) };
          setModelStats(newStats);
          localStorage.setItem('tiq_modelStats', JSON.stringify(newStats));

          setBets(prev => {
            const updated = prev.map(bet => {
              if (bet.status !== 'PENDING') return bet;
              const res = newResults.find(r => r.track === track && r.raceNum === bet.raceNum);
              if (!res) return bet;
              const won = res.winner?.box === bet.box;
              return { ...bet, status: won ? 'WON' : 'LOST', returns: won ? +(bet.stake * bet.odds).toFixed(2) : 0 };
            });
            localStorage.setItem('tiq_bets', JSON.stringify(updated));
            return updated;
          });
        }
        setStatus('Results in — model updated');
        notify('✓ Results fetched & model updated');
      }
    } catch (e) { setStatus('Result fetch failed'); }
    setFetchingResults(false);
  }, [weights, raceData, results, modelStats]);

  useEffect(() => {
    fetchRaces(AU_TRACKS[trackIdx]);
  }, [trackIdx]);

  useEffect(() => {
    clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      fetchRaces(AU_TRACKS[trackIdx]);
      fetchResults(AU_TRACKS[trackIdx]);
    }, REFRESH_INTERVAL);
    return () => clearInterval(timerRef.current);
  }, [trackIdx, fetchRaces, fetchResults]);

  useEffect(() => {
    if (!raceData) return;
    setRaceData(prev => ({
      ...prev,
      races: prev.races.map(race => {
        const scored = calcProbs(race.dogs, weights);
        return { ...race, dogs: scored, topPick: [...scored].sort((a, b) => b.aiScore - a.aiScore)[0] };
      }),
    }));
  }, [weights]);

  const getAITip = async (race) => {
    setAiModal({ race, text: '', loading: true });
    const track = raceData?.track || AU_TRACKS[trackIdx];
    const resultForRace = results.find(r => r.track === track && r.raceNum === race.raceNum);
    const pastCtx = resultForRace ? `THIS RACE HAS BEEN RUN: Winner Box ${resultForRace.winner?.box} ${resultForRace.winner?.name}.` : `Model accuracy: ${modelStats.accuracy}% from ${modelStats.total} races.`;
    const dogLines = race.dogs.map(d => `Box ${d.box}: ${d.name} | ${d.trainer} | Form: ${d.form} | Score: ${d.aiScore}/99 | Win%: ${d.winProb}% | TAB: $${d.odds} | ${d.value}`).join('\n');
    const sys = `You are TrackIQ, Australia's sharpest greyhound tipster. Be direct, punchy, Aussie.`;
    const prompt = `Race ${race.raceNum} at ${track} — ${race.dist}m ${race.grade}\n${pastCtx}\n\nDogs:\n${dogLines}\n\nGive: 1. TOP SELECTION 2. VALUE BET 3. SUGGESTED BET 4. AVOID. Max 180 words.`;
    try {
      const text = await callClaude(sys, prompt, false);
      setAiModal({ race, text, loading: false });
    } catch { setAiModal({ race, text: 'Analysis unavailable.', loading: false }); }
  };

  const addBet = () => {
    if (!selDog || !betModal) return;
    const bet = {
      id: Date.now(), date: new Date().toLocaleDateString('en-AU'),
      track: raceData?.track, raceNum: betModal.raceNum,
      race: `R${betModal.raceNum}`, dog: selDog.name, box: selDog.box,
      betType: selType, stake: +selStake, odds: selDog.odds,
      aiScore: selDog.aiScore, winProb: selDog.winProb, status: 'PENDING', returns: 0,
    };
    const updated = [bet, ...bets];
    setBets(updated);
    localStorage.setItem('tiq_bets', JSON.stringify(updated));
    setBetModal(null);
    notify(`Bet added: $${selStake} on Box ${bet.box} ${bet.dog} @ $${bet.odds}`);
  };

  const track = AU_TRACKS[trackIdx];
  const profit = bets.filter(b => b.status !== 'PENDING').reduce((s, b) => s + b.returns - b.stake, 0);
  const pending = bets.filter(b => b.status === 'PENDING').length;

  return (
    <>
      <Head>
        <title>TrackIQ — Greyhound Racing</title>
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <link href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@400;600;700;800;900&family=JetBrains+Mono:wght@400;700&display=swap" rel="stylesheet" />
      </Head>
      <style global jsx>{`
        *{box-sizing:border-box;margin:0;padding:0;}
        body{background:#060608;font-family:'Barlow Condensed',sans-serif;color:#e0e0f0;}
        ::-webkit-scrollbar{width:3px;}
        ::-webkit-scrollbar-thumb{background:#1c1c2e;}
        @keyframes fadeUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}
        @keyframes pulse{0%,100%{opacity:.3}50%{opacity:1}}
        @keyframes ticker{0%{transform:translateX(0)}100%{transform:translateX(-50%)}}
      `}</style>

      <div style={{maxWidth:430,margin:'0 auto',minHeight:'100vh'}}>
        {notification && (
          <div style={{position:'fixed',top:12,left:'50%',transform:'translateX(-50%)',zIndex:999,
            background:'#0a1f14',border:'1px solid #00c97d',borderRadius:10,padding:'9px 18px',
            color:'#fff',fontSize:12,whiteSpace:'nowrap',animation:'fadeUp .2s ease',maxWidth:'88vw',textAlign:'center'}}>
            {notification.msg}
          </div>
        )}

        {/* HEADER */}
        <div style={{background:'#0a0a12',borderBottom:'1px solid #1c1c2e',position:'sticky',top:0,zIndex:50,padding:'12px 16px 0'}}>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start'}}>
            <div>
              <div style={{color:'#FFD200',fontSize:9,letterSpacing:5,marginBottom:2}}>AUSTRALIAN GREYHOUNDS · LIVE</div>
              <div style={{fontSize:32,fontWeight:900,lineHeight:1,letterSpacing:-1,color:'#fff'}}>
                TRACK<span style={{color:'#FFD200'}}>IQ</span>
              </div>
              <div style={{display:'flex',gap:8,alignItems:'center',marginTop:4}}>
                <div style={{width:7,height:7,borderRadius:'50%',background:refreshing||fetchingResults?'#FFD200':'#00c97d',
                  animation:refreshing||fetchingResults?'pulse 1s infinite':'none'}} />
                <div style={{color:'#333355',fontSize:10}}>{status}</div>
              </div>
            </div>
            <div style={{display:'flex',gap:6}}>
              {[{label:'MODEL',value:modelStats.total>0?`${modelStats.accuracy}%`:'—',color:'#FFD200',sub:`${modelStats.total} races`},
                {label:'P&L',value:`${profit>=0?'+':''}$${profit.toFixed(0)}`,color:profit>=0?'#00c97d':'#ff4d6d',sub:'units'}
              ].map(s=>(
                <div key={s.label} style={{background:'#060608',border:'1px solid #1c1c2e',borderRadius:10,padding:'8px 12px',textAlign:'right'}}>
                  <div style={{color:'#333355',fontSize:8,letterSpacing:1}}>{s.label}</div>
                  <div style={{color:s.color,fontSize:18,fontWeight:800,lineHeight:1}}>{s.value}</div>
                  <div style={{color:'#333355',fontSize:8}}>{s.sub}</div>
                </div>
              ))}
            </div>
          </div>

          {ticker.length > 0 && (
            <div style={{overflow:'hidden',height:22,background:'#06060c',borderTop:'1px solid #1c1c2e',marginTop:8}}>
              <div style={{display:'inline-flex',animation:'ticker 25s linear infinite',whiteSpace:'nowrap'}}>
                {[...ticker,...ticker].map((t,i)=>(
                  <span key={i} style={{color:'#FFD200',fontSize:9,letterSpacing:1,marginRight:48,paddingTop:4,display:'inline-block'}}>◆ {t}</span>
                ))}
              </div>
            </div>
          )}

          <div style={{display:'flex',padding:'10px 0 0',gap:2}}>
            {[['races','🐕 RACES'],['model','🤖 MODEL'],['bets',`📋 BETS${pending>0?` (${pending})`:''}`],['stats','📊 STATS']].map(([key,label])=>(
              <button key={key} onClick={()=>setTab(key)} style={{flex:1,padding:'7px 2px 6px',border:'none',
                borderBottom:`3px solid ${tab===key?'#FFD200':'transparent'}`,background:'transparent',
                color:tab===key?'#FFD200':'#333355',fontSize:10,fontWeight:700,cursor:'pointer',
                fontFamily:"'Barlow Condensed',sans-serif",transition:'all .15s'}}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* RACES TAB */}
        {tab==='races' && (
          <div style={{animation:'fadeUp .3s ease'}}>
            <div style={{overflowX:'auto',padding:'14px 16px 8px',whiteSpace:'nowrap'}}>
              {AU_TRACKS.map((t,i)=>(
                <button key={t} onClick={()=>setTrackIdx(i)} style={{
                  display:'inline-block',padding:'5px 12px',borderRadius:20,marginRight:6,
                  border:`1px solid ${trackIdx===i?'#FFD200':'#1c1c2e'}`,
                  background:trackIdx===i?'rgba(255,210,0,.08)':'transparent',
                  color:trackIdx===i?'#FFD200':'#333355',fontSize:10,fontWeight:600,cursor:'pointer',
                  fontFamily:"'Barlow Condensed',sans-serif"}}>
                  {t}
                </button>
              ))}
            </div>

            <button onClick={()=>fetchResults(track)} disabled={fetchingResults} style={{
              display:'block',width:'calc(100% - 32px)',margin:'0 16px 14px',
              background:'rgba(0,201,125,.06)',border:'1px solid rgba(0,201,125,.2)',
              color:fetchingResults?'#FFD200':'#00c97d',borderRadius:10,padding:10,fontSize:12,fontWeight:700,
              cursor:'pointer',fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1}}>
              {fetchingResults?'🔄 AI FETCHING RESULTS & UPDATING MODEL...':'⚡ FETCH LATEST RESULTS + UPDATE AI MODEL'}
            </button>

            {!raceData||refreshing ? (
              [1,2,3].map(i=>(
                <div key={i} style={{background:'#0a0a14',border:'1px solid #1c1c2e',borderRadius:14,
                  height:80,margin:'0 16px 10px',display:'flex',alignItems:'center',justifyContent:'center',
                  color:'#FFD200',fontSize:10,letterSpacing:3,animation:'pulse 1.5s infinite'}}>
                  AI FETCHING LIVE DATA...
                </div>
              ))
            ) : raceData.races?.map((race,idx)=>(
              <RaceCard key={race.raceNum} race={race} idx={idx}
                expanded={expandedRace===idx}
                result={results.find(r=>r.track===track&&r.raceNum===race.raceNum)}
                onToggle={()=>setExpandedRace(expandedRace===idx?-1:idx)}
                onAI={()=>getAITip(race)}
                onBet={()=>{setBetModal(race);setSelDog(race.topPick||race.dogs?.[0]);}}
              />
            ))}
          </div>
        )}

        {/* MODEL TAB */}
        {tab==='model' && (
          <div style={{padding:16,animation:'fadeUp .3s ease'}}>
            <div style={{color:'#FFD200',fontSize:10,letterSpacing:3,marginBottom:12}}>AI WEIGHT CALIBRATION</div>
            <div style={{background:'#0a0a14',border:'1px solid #1c1c2e',borderRadius:14,padding:18,marginBottom:16}}>
              <div style={{color:'#444466',fontSize:11,lineHeight:1.6,marginBottom:14}}>
                Weights auto-adjust after every result fetch. The model learns what actually predicts winners.
              </div>
              {Object.entries(weights).map(([k,v])=>(
                <div key={k} style={{marginBottom:14}}>
                  <div style={{display:'flex',justifyContent:'space-between',marginBottom:6}}>
                    <span style={{color:'#666688',fontSize:11}}>{({form:'Recent Form',winRate:'Win Rate',boxDraw:'Box Draw',speed:'Speed Rating'})[k]}</span>
                    <span style={{color:'#FFD200',fontSize:12,fontWeight:700}}>{v}%</span>
                  </div>
                  <input type="range" min={5} max={65} value={v}
                    onChange={e=>{const nw={...weights,[k]:+e.target.value};setWeights(nw);localStorage.setItem('tiq_weights',JSON.stringify(nw));}}
                    style={{width:'100%',accentColor:'#FFD200',height:3}} />
                </div>
              ))}
            </div>
            <div style={{color:'#FFD200',fontSize:10,letterSpacing:3,marginBottom:12}}>PERFORMANCE</div>
            <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10}}>
              {[{label:'ACCURACY',value:modelStats.total>0?`${modelStats.accuracy}%`:'—',color:'#FFD200'},
                {label:'RACES TRACKED',value:modelStats.total,color:'#e0e0f0'},
                {label:'CORRECT TIPS',value:modelStats.correct,color:'#00c97d'},
                {label:'MODEL ROI',value:modelStats.total>0?`${modelStats.roi}%`:'—',color:modelStats.roi>=0?'#00c97d':'#ff4d6d'}
              ].map(s=>(
                <div key={s.label} style={{background:'#0a0a14',border:'1px solid #1c1c2e',borderRadius:12,padding:14}}>
                  <div style={{color:'#333355',fontSize:9,letterSpacing:2,marginBottom:6}}>{s.label}</div>
                  <div style={{color:s.color,fontSize:28,fontWeight:900,lineHeight:1}}>{s.value}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* BETS TAB */}
        {tab==='bets' && (
          <div style={{padding:16,animation:'fadeUp .3s ease'}}>
            <div style={{color:'#FFD200',fontSize:10,letterSpacing:3,marginBottom:12}}>MY BETS</div>
            {bets.length===0 ? (
              <div style={{textAlign:'center',padding:'60px 20px',color:'#1c1c2e'}}>
                <div style={{fontSize:40,marginBottom:12}}>🐕</div>
                <div style={{fontSize:18,fontWeight:700}}>No bets yet</div>
              </div>
            ) : bets.map(bet=>(
              <div key={bet.id} style={{background:'#0a0a14',
                border:`1px solid ${bet.status==='WON'?'#00c97d30':bet.status==='LOST'?'#ff4d6d20':'#1c1c2e'}`,
                borderRadius:12,padding:'12px 14px',marginBottom:10,display:'flex',justifyContent:'space-between',alignItems:'center'}}>
                <div>
                  <div style={{display:'flex',gap:8,alignItems:'center',marginBottom:4}}>
                    <div style={{width:22,height:22,borderRadius:5,background:BOX_COLORS[bet.box-1]||'#555',
                      display:'flex',alignItems:'center',justifyContent:'center',fontSize:11,fontWeight:800,color:'#fff'}}>{bet.box}</div>
                    <div style={{color:'#e0e0f0',fontSize:14,fontWeight:700}}>{bet.dog}</div>
                  </div>
                  <div style={{color:'#333355',fontSize:10}}>{bet.date} · {bet.track} {bet.race} · {bet.betType}</div>
                  <div style={{color:'#444466',fontSize:11,marginTop:2}}>${bet.stake} @ ${bet.odds} · AI {bet.aiScore}/99</div>
                </div>
                <div style={{textAlign:'right'}}>
                  <div style={{color:bet.status==='WON'?'#00c97d':bet.status==='LOST'?'#ff4d6d':'#FFD200',fontSize:12,fontWeight:800,marginBottom:4}}>{bet.status}</div>
                  <div style={{color:bet.returns>0?'#00c97d':bet.status==='LOST'?'#ff4d6d':'#555',fontSize:20,fontWeight:900}}>
                    {bet.status==='WON'?`+$${(bet.returns-bet.stake).toFixed(2)}`:bet.status==='LOST'?`-$${bet.stake}`:'—'}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* STATS TAB */}
        {tab==='stats' && (
          <div style={{padding:16,animation:'fadeUp .3s ease'}}>
            <div style={{color:'#FFD200',fontSize:10,letterSpacing:3,marginBottom:12}}>PERFORMANCE</div>
            {(() => {
              const settled = bets.filter(b=>b.status!=='PENDING');
              const won = settled.filter(b=>b.status==='WON');
              const staked = settled.reduce((s,b)=>s+b.stake,0);
              const returns = settled.reduce((s,b)=>s+b.returns,0);
              const p = returns-staked;
              return (
                <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:10,marginBottom:16}}>
                  {[{label:'BETS PLACED',value:settled.length,color:'#e0e0f0'},
                    {label:'WINNERS',value:won.length,color:'#00c97d'},
                    {label:'STRIKE RATE',value:settled.length>0?`${((won.length/settled.length)*100).toFixed(0)}%`:'—',color:'#FFD200'},
                    {label:'NET P&L',value:`${p>=0?'+':''}$${p.toFixed(2)}`,color:p>=0?'#00c97d':'#ff4d6d'}
                  ].map(s=>(
                    <div key={s.label} style={{background:'#0a0a14',border:'1px solid #1c1c2e',borderRadius:12,padding:14}}>
                      <div style={{color:'#333355',fontSize:9,letterSpacing:2,marginBottom:6}}>{s.label}</div>
                      <div style={{color:s.color,fontSize:26,fontWeight:900,lineHeight:1}}>{s.value}</div>
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        )}

        {/* AI Modal */}
        {aiModal && (
          <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,.92)',zIndex:100,
            display:'flex',alignItems:'center',justifyContent:'center',padding:16}}>
            <div style={{background:'#0a0a14',border:'1px solid rgba(255,210,0,.3)',borderRadius:16,
              width:'100%',maxWidth:430,padding:22,maxHeight:'80vh',overflowY:'auto',animation:'fadeUp .25s ease'}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'flex-start',marginBottom:16}}>
                <div>
                  <div style={{color:'#FFD200',fontSize:9,letterSpacing:4,marginBottom:4}}>TRACKIQ · LIVE ANALYSIS</div>
                  <div style={{fontSize:22,fontWeight:900}}>R{aiModal.race.raceNum} Analysis</div>
                </div>
                <button onClick={()=>setAiModal(null)} style={{background:'transparent',border:'1px solid #1c1c2e',color:'#555',borderRadius:8,padding:'5px 12px',cursor:'pointer'}}>✕</button>
              </div>
              {aiModal.loading ? (
                <div style={{textAlign:'center',padding:'40px 0'}}>
                  <div style={{color:'#FFD200',fontSize:10,letterSpacing:4,marginBottom:16}}>ANALYSING...</div>
                  <div style={{display:'flex',gap:8,justifyContent:'center'}}>
                    {[0,1,2].map(i=><div key={i} style={{width:10,height:10,borderRadius:'50%',background:'#FFD200',animation:'pulse 1.2s infinite',animationDelay:`${i*.2}s`}} />)}
                  </div>
                </div>
              ) : (
                <div style={{color:'#a0a0c0',fontFamily:"'JetBrains Mono',monospace",fontSize:12,lineHeight:1.85,whiteSpace:'pre-wrap',background:'#060608',borderRadius:10,padding:16,border:'1px solid #1c1c2e'}}>{aiModal.text}</div>
              )}
            </div>
          </div>
        )}

        {/* Bet Modal */}
        {betModal && (
          <div style={{position:'fixed',inset:0,background:'rgba(0,0,0,.88)',zIndex:100,display:'flex',alignItems:'flex-end',justifyContent:'center'}}>
            <div style={{background:'#0a0a14',border:'1px solid #1c1c2e',borderRadius:'16px 16px 0 0',width:'100%',maxWidth:430,padding:20,animation:'fadeUp .2s ease'}}>
              <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:16}}>
                <div style={{fontSize:20,fontWeight:800,color:'#e0e0f0'}}>Add Bet — R{betModal.raceNum}</div>
                <button onClick={()=>setBetModal(null)} style={{background:'transparent',border:'1px solid #1c1c2e',color:'#555',borderRadius:8,padding:'4px 10px',cursor:'pointer'}}>✕</button>
              </div>
              <div style={{color:'#444466',fontSize:10,letterSpacing:1,marginBottom:8}}>SELECT DOG</div>
              <div style={{overflowX:'auto',marginBottom:14}}>
                <div style={{display:'flex',gap:6,width:'max-content',paddingBottom:4}}>
                  {betModal.dogs?.filter(d=>!d.scratched).map(d=>(
                    <div key={d.box} onClick={()=>setSelDog(d)} style={{padding:'6px 10px',borderRadius:9,cursor:'pointer',textAlign:'center',
                      border:`1px solid ${selDog?.box===d.box?'#FFD200':'#1c1c2e'}`,
                      background:selDog?.box===d.box?'rgba(255,210,0,.08)':'transparent'}}>
                      <div style={{width:22,height:22,borderRadius:5,background:BOX_COLORS[d.box-1],display:'flex',alignItems:'center',justifyContent:'center',fontSize:11,fontWeight:800,color:'#fff',margin:'0 auto 3px'}}>{d.box}</div>
                      <div style={{fontSize:9,color:'#888',whiteSpace:'nowrap'}}>{d.name.split(' ')[0]}</div>
                      <div style={{fontSize:13,fontWeight:900,color:'#FFD200'}}>${d.odds}</div>
                    </div>
                  ))}
                </div>
              </div>
              <div style={{color:'#444466',fontSize:10,letterSpacing:1,marginBottom:8}}>BET TYPE</div>
              <div style={{display:'flex',gap:6,marginBottom:14}}>
                {['WIN','EACH WAY','PLACE'].map(t=>(
                  <button key={t} onClick={()=>setSelType(t)} style={{flex:1,padding:8,borderRadius:9,
                    border:`1px solid ${selType===t?'#FFD200':'#1c1c2e'}`,
                    background:selType===t?'rgba(255,210,0,.08)':'transparent',
                    color:selType===t?'#FFD200':'#555',fontSize:11,fontWeight:700,cursor:'pointer',fontFamily:"'Barlow Condensed',sans-serif"}}>{t}</button>
                ))}
              </div>
              <div style={{color:'#444466',fontSize:10,letterSpacing:1,marginBottom:8}}>STAKE</div>
              <div style={{display:'flex',gap:6,marginBottom:14}}>
                {['5','10','20','50'].map(s=>(
                  <button key={s} onClick={()=>setSelStake(s)} style={{flex:1,padding:8,borderRadius:9,
                    border:`1px solid ${selStake===s?'#FFD200':'#1c1c2e'}`,
                    background:selStake===s?'rgba(255,210,0,.08)':'transparent',
                    color:selStake===s?'#FFD200':'#555',fontSize:14,fontWeight:700,cursor:'pointer',fontFamily:"'Barlow Condensed',sans-serif"}}>${s}</button>
                ))}
              </div>
              {selDog && (
                <div style={{background:'rgba(255,210,0,.04)',border:'1px solid rgba(255,210,0,.1)',borderRadius:10,padding:'10px 14px',marginBottom:14}}>
                  <div style={{display:'flex',justifyContent:'space-between',marginBottom:4}}>
                    <span style={{color:'#888',fontSize:12}}>Potential return</span>
                    <span style={{color:'#FFD200',fontSize:16,fontWeight:800}}>${(+selStake*selDog.odds).toFixed(2)}</span>
                  </div>
                  <div style={{display:'flex',justifyContent:'space-between'}}>
                    <span style={{color:'#888',fontSize:12}}>AI win probability</span>
                    <span style={{color:'#00c97d',fontSize:12,fontWeight:700}}>{selDog.winProb}%</span>
                  </div>
                </div>
              )}
              <button onClick={addBet} style={{width:'100%',background:'#FFD200',border:'none',borderRadius:11,padding:14,color:'#060608',fontSize:16,fontWeight:900,cursor:'pointer',fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1}}>CONFIRM BET</button>
            </div>
          </div>
        )}

        <div style={{height:50}} />
      </div>
    </>
  );
}

function RaceCard({ race, idx, expanded, result, onToggle, onAI, onBet }) {
  return (
    <div style={{background:'#0a0a14',border:`1px solid ${expanded?'#FFD200':result?'#00c97d30':'#1c1c2e'}`,borderRadius:14,margin:'0 16px 10px',overflow:'hidden',transition:'border-color .2s'}}>
      <div onClick={onToggle} style={{padding:'12px 14px',display:'flex',justifyContent:'space-between',alignItems:'center',cursor:'pointer'}}>
        <div>
          <div style={{color:'#FFD200',fontSize:10,letterSpacing:.5,marginBottom:3}}>
            {result&&<span style={{background:'rgba(0,201,125,.1)',color:'#00c97d',fontSize:9,padding:'2px 7px',borderRadius:10,border:'1px solid rgba(0,201,125,.2)',marginRight:8}}>RESULT IN</span>}
            {race.time} · {race.dist}m · {race.grade}
          </div>
          <div style={{fontSize:22,fontWeight:900,color:'#e0e0f0',letterSpacing:-.5}}>Race {race.raceNum}</div>
          {race.topPick&&!result&&<div style={{color:'#444466',fontSize:10,marginTop:2}}>★ Top pick: Box {race.topPick.box} {race.topPick.name} ({race.topPick.winProb}%)</div>}
          {result&&<div style={{color:'#00c97d',fontSize:10,marginTop:2}}>🥇 Box {result.winner?.box} {result.winner?.name} · ${result.dividends?.win}</div>}
        </div>
        <div style={{display:'flex',gap:6,alignItems:'center'}}>
          <button onClick={e=>{e.stopPropagation();onAI();}} style={{background:'rgba(255,210,0,.08)',border:'1px solid rgba(255,210,0,.25)',color:'#FFD200',borderRadius:8,padding:'6px 10px',fontSize:10,fontWeight:700,cursor:'pointer',fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1}}>AI TIPS</button>
          <span style={{color:'#1c1c2e',fontSize:14}}>{expanded?'▲':'▼'}</span>
        </div>
      </div>
      {expanded && (
        <div style={{borderTop:'1px solid #1c1c2e'}}>
          <div style={{display:'grid',gridTemplateColumns:'26px 1fr 50px 42px 50px 44px',gap:4,padding:'6px 14px',background:'#060608',color:'#1c1c2e',fontSize:9,letterSpacing:1}}>
            <div/><div>DOG / TRAINER</div><div style={{textAlign:'center'}}>FORM</div><div style={{textAlign:'center'}}>AI</div><div style={{textAlign:'right'}}>ODDS</div><div style={{textAlign:'center'}}>SIG</div>
          </div>
          {race.dogs?.map(dog=>(
            <div key={dog.box} style={{display:'grid',gridTemplateColumns:'26px 1fr 50px 42px 50px 44px',gap:4,padding:'9px 14px',borderTop:'1px solid #0d0d18',alignItems:'center',background:dog.box===race.topPick?.box?'rgba(255,210,0,.025)':'transparent'}}>
              <div style={{width:22,height:22,borderRadius:5,background:BOX_COLORS[dog.box-1]||'#555',display:'flex',alignItems:'center',justifyContent:'center',fontSize:11,fontWeight:800,color:'#fff'}}>{dog.box}</div>
              <div>
                <div style={{fontSize:13,fontWeight:700,color:dog.box===race.topPick?.box?'#FFD200':'#e0e0f0'}}>
                  {dog.name}{dog.box===race.topPick?.box?' ★':''}{result?.winner?.box===dog.box?' 🥇':''}
                </div>
                <div style={{color:'#333355',fontSize:9}}>{dog.trainer}</div>
              </div>
              <div style={{textAlign:'center',color:'#444466',fontSize:10}}>{dog.form}</div>
              <div style={{textAlign:'center'}}>
                <span style={{background:`${dog.aiScore>=75?'rgba(0,201,125,.12)':dog.aiScore>=55?'rgba(255,210,0,.12)':'rgba(255,77,109,.1)'}`,color:dog.aiScore>=75?'#00c97d':dog.aiScore>=55?'#FFD200':'#ff4d6d',padding:'2px 5px',borderRadius:4,fontSize:10,fontWeight:700}}>{dog.aiScore}</span>
              </div>
              <div style={{textAlign:'right',color:dog.odds<=3?'#00c97d':dog.odds<=7?'#FFD200':'#ff8c42',fontSize:16,fontWeight:900}}>${dog.odds}</div>
              <div style={{textAlign:'center'}}>
                <span style={{background:dog.value==='VALUE'?'rgba(0,201,125,.12)':dog.value==='AVOID'?'rgba(255,77,109,.1)':'rgba(255,255,255,.04)',color:dog.value==='VALUE'?'#00c97d':dog.value==='AVOID'?'#ff4d6d':'#444',padding:'2px 5px',borderRadius:4,fontSize:8,fontWeight:700,letterSpacing:.5}}>{dog.value}</span>
              </div>
            </div>
          ))}
          <div style={{padding:'10px 14px',borderTop:'1px solid #1c1c2e'}}>
            <button onClick={onBet} style={{width:'100%',background:'rgba(255,210,0,.08)',border:'1px solid rgba(255,210,0,.3)',color:'#FFD200',borderRadius:10,padding:10,fontSize:13,fontWeight:700,cursor:'pointer',fontFamily:"'Barlow Condensed',sans-serif",letterSpacing:1}}>+ ADD BET</button>
          </div>
        </div>
      )}
    </div>
  );
}
