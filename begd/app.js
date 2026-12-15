const $=s=>document.querySelector(s), fmt=(n,d=0)=>n==null?'—':Number(n).toLocaleString('en-US',{maximumFractionDigits:d}), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const shortDate=d=>d?new Date(`${d}T12:00:00+06:00`).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'Asia/Dhaka'}):'unavailable';
function restoreScrollPosition(x,y){if(typeof window==='undefined'||typeof window.scrollTo!=='function')return;const restore=()=>window.scrollTo(x,y);if(typeof window.requestAnimationFrame==='function')window.requestAnimationFrame(restore);else restore();}
const colors={Gas:'#4e79a7',Coal:'#79706e',HFO:'#f28e2b',HSD:'#e15759',Hydro:'#59a14f',Solar:'#edc948',Imports:'#b07aa1',Wind:'#76b7b2',Nuclear:'#8b5bc7',LiquidFuel:'#9c755f'};
let data, request=0, operatingDateRequest=0, pendingOperatingDateScroll=null, operatingDateScrollLock=null, previousForecastPromise=Promise.resolve();
let currentDayData=null, currentDayRequest=0, currentDayError=null, currentDayChartUpdatedAt=null;
let realtimeYesterday=false, dailyEventCategory='';
const comparisonData={yesterday:null,tomorrow:null,highest:null}, comparisonRequests={yesterday:0,tomorrow:0,highest:0};
const customComparisons=new Map(), pinnedComparisons={};
const chartVisibility=new Map();
let previousForecastReport=null, previousForecastRequest=0;
let dispatchChartStyle='line', shedChartStyle='bar', fuelMixStyle='bar', regionalSnapshotStyle='stacked', enCurveChartStyle='area';
let chartId=0; const chartData=new Map(); let enCurveTableMode='energy';
let selectedRegionalFuel=null,plantDetailObserver=null;
let selectedSubstationKey=null,substationHistoryDays=30,substationHistoryIndex=null,substationHistoryIndexLoad=null;
const substationHistoryRecords=new Map();
const comparisonSources=()=>[
 ['yesterday',comparisonData.yesterday,'#a77cc1','#81a2cb'],
 ['tomorrow',comparisonData.tomorrow,'#ed8065','#54b9a4'],
 ['highest',comparisonData.highest,'#d9ae70','#d2834b'],
 ...[...customComparisons].filter(([,item])=>item.report).map(([date,item])=>{const style=comparisonStyle(date);return ['custom_'+date,item.report,style.color,style.color]}),
].filter(([,report])=>report).filter(([,report],index,items)=>items.findIndex(([,other])=>other.date===report.date)===index);
const dayLabel=day=>({current:'Current day',yesterday:'Yesterday',tomorrow:'Tomorrow',highest:'Highest generation day'}[day]||(day.startsWith('custom_')?'Operating date '+day.slice(7):day));
function comparedRows(baseRows, sources, fields){
 const rows=baseRows.map(row=>({...row})),series=[];
 for(const [day,report,demandColor,generationColor] of sources){
  const byTime=new Map((report.hourly||[]).map(row=>[row.time,row]));
  for(const field of fields){
   const key=`${field.key}_${day}`,family=field.key==='generation_mw'?'generation':field.key==='demand_mw'?'demand':null;series.push({key,name:`${field.name} · ${dayLabel(day)}`,color:field.key==='generation_mw'?generationColor:demandColor,bar:field.bar||false,dash:family==='demand'||field.key==='shed_mw',family,source:day});
   rows.forEach(row=>{const other=byTime.get(row.time);row[key]=other?other[field.key]:null});
  }
 }
 return {rows,series};
}
function eveningPeakNote(report){
 const peak=report.summary?.peak_demand_mw;
 if(!Number.isFinite(peak))return 'Generation side';
 const readings=(report.hourly||[]).filter(row=>/^(?:1[6-9]|2[0-3]):[0-5]\d$/.test(row.time)&&Number.isFinite(row.demand_mw));
 const maximum=readings.length?Math.max(...readings.map(row=>row.demand_mw)):null;
 if(maximum===null||Math.abs(maximum-peak)>0.01)return 'Generation side · time not available';
 const times=[...new Set(readings.filter(row=>Math.abs(row.demand_mw-peak)<=0.01).map(row=>row.time))].sort();
 return 'Generation side · '+times.join(', ')+' BST (observed)';
}
function peakIcon(period){return period==='day'?'<svg class="peak-icon" aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2"/></svg>':'<svg class="peak-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="M20 15.5A9 9 0 0 1 8.5 4a9 9 0 1 0 11.5 11.5Z"/></svg>'}
function metric(label,value,unit,note){const peak=label.includes('day peak')?'day':label.includes('evening peak')?'evening':null;return `<div class="metric${peak?' forecast-'+peak:''}"><div class="label">${peak?peakIcon(peak):''}${label}</div><div class="value">${value}<span>${unit}</span></div><small>${note}</small>${window.BEGDMetricMethods?.render(label,{report:data,curve:location.hash==='#en-curve'})||''}</div>`}
function chartScale(rows,series){
 const values=rows.flatMap(r=>series.map(s=>r[s.key])).filter(v=>typeof v==="number"&&Number.isFinite(v));
 if(!values.length)return {min:0,max:1,step:0.25};
 const low=Math.min(...values),high=Math.max(...values),bar=series.some(s=>s.bar);
 const padding=Math.max((high-low)*0.08,Math.abs(high)*0.002,0.5);
 let min=bar?Math.min(0,low):Math.max(low>=0?0:-Infinity,low-padding),max=high+padding;
 const rough=(max-min)/4,power=10**Math.floor(Math.log10(rough));
 const step=[1,2,2.5,5,10].map(n=>n*power).find(n=>n>=rough);
 const boundary=step/5;min=Math.floor(min/boundary)*boundary;max=Math.ceil(max/boundary)*boundary;
 if(max<=min)max=min+step;
 return {min,max,step};
}
// Use the same SVG geometry for legend samples and their plotted series.
const seriesDash=s=>s.dashArray||(s.dot?'1 5':s.dash?'6 4':'none');
function seriesMarker(item,x,y,r,attributes='',title=''){
 const color=esc(item.color),caption=title?`<title>${esc(title)}</title>`:'';
 const shape=item.marker||'circle';
 if(shape==='circle')return `<circle ${attributes} cx="${x}" cy="${y}" r="${r}" fill="${color}">${caption}</circle>`;
 const paths={diamond:`M 0 ${-r*1.4} L ${r*1.4} 0 L 0 ${r*1.4} L ${-r*1.4} 0 Z`,triangle:`M 0 ${-r*1.5} L ${r*1.4} ${r} L ${-r*1.4} ${r} Z`,'triangle-down':`M 0 ${r*1.5} L ${r*1.4} ${-r} L ${-r*1.4} ${-r} Z`,cross:`M ${-r} ${-r} L ${r} ${r} M ${-r} ${r} L ${r} ${-r}`,plus:`M ${-r*1.3} 0 H ${r*1.3} M 0 ${-r*1.3} V ${r*1.3}`};
 const open=shape==='cross'||shape==='plus';
 const geometry=shape==='square'?`<rect x="${-r}" y="${-r}" width="${2*r}" height="${2*r}"/>`:`<path d="${paths[shape]||paths.diamond}"${open?` fill="none" stroke="${color}" stroke-width="1.8"`:''}/>`;
 return `<g ${attributes} data-marker="${shape}" transform="translate(${x} ${y})" fill="${color}">${geometry}${caption}</g>`;
}
let swatchId=0;
function hatchPattern(id,item,index){
 const size=8+(index%3)*2,angle=[0,45,90,135][index%4];
 return `<pattern id="${id}" width="${size}" height="${size}" patternUnits="userSpaceOnUse" patternTransform="rotate(${angle})"><rect width="${size}" height="${size}" fill="${item.color}"/><path d="M 0 0 V ${size}" stroke="#fff" stroke-opacity=".48" stroke-width="2"/></pattern>`;
}
function legendSwatch(item,index=0){
 const color=esc(item.color),dash=seriesDash(item);
 const kind=item.hatch?'hatched fill':item.outline?'outline':item.bar||item.area?'solid fill':item.pointsOnly&&!item.connectPoints?'points':item.dot||dash==='2 4'?'dotted line':dash==='8 3 2 3'?'dash-dot line':dash==='none'?'solid line':'dashed line';
 let sample;
 if(item.hatch){const id='legend-hatch-'+(++swatchId);sample=`<defs>${hatchPattern(id,item,index)}</defs><rect x="1" y="1" width="44" height="14" fill="url(#${id})" stroke="${color}"/>`}
 else if(item.outline||item.bar||item.area)sample=`<rect x="1" y="1" width="44" height="14" fill="${item.outline?'none':color}" stroke="${color}" stroke-width="${item.outline?'1.5':'1'}"/>`;
 else sample=`${item.pointsOnly&&!item.connectPoints?'':`<path d="M 2 8 H 44" fill="none" stroke="${color}" stroke-width="2.5" stroke-dasharray="${dash}" ${item.dot?'stroke-linecap="round"':''}/>`}${item.noMarkers?'':[10,23,36].map(x=>seriesMarker(item,x,8,item.pointsOnly?3:2.5)).join('')}`;
 const description=kind+(item.marker&&!item.noMarkers&&!item.bar&&!item.area?' · '+item.marker+' markers':'');
 return `<svg class="series-swatch" width="46" height="16" viewBox="0 0 46 16" role="img" aria-label="${esc((item.name||'Series')+' · '+description)}"><title>${esc(description)}</title>${sample}</svg>`;
}
function chartLegend(series,balanceLegend,wrapLegend,familyLegend,forecastLegend,publishedLegend){
 const swatch=s=>legendSwatch(s,series.indexOf(s));
 const icon=s=>s.fuelIcon?`<span class="series-fuel-icon" style="--fuel-icon:url('plant-icons/${esc(s.fuelIcon)}');color:${s.color}" aria-hidden="true"></span>`:'';
 if(forecastLegend){
  const combined=typeof forecastLegend==='object'&&forecastLegend.combine;
  const label=s=>`<label><input type="checkbox" data-toggle-series="${s.key}" ${s.family==='forecast'||s.family==='published'?'data-series-family="'+(combined?'forecasts':s.family)+'"':''} ${s.defaultVisible===false?'':'checked'}>${swatch(s)}<span data-series-label="${esc(s.key)}" tabindex="0">${icon(s)}${esc(s.name)}</span></label>`;
  const group=(family,title,items=series.filter(s=>s.family===family))=>items.length?`<fieldset class="forecast-layer"><legend><label><input type="checkbox" data-toggle-family="${family}" ${items.every(s=>s.defaultVisible!==false)?'checked':''}>${esc(title)}</label></legend><div class="legend legend-wrap">${items.map(label).join('')}</div></fieldset>`:'';
  if(combined)return `<div class="legend legend-wrap">${series.filter(s=>s.family!=='forecast'&&s.family!=='published').map(label).join('')}</div>${group('forecasts',forecastLegend.title||'Forecasts',[...series.filter(s=>s.family==='published'),...series.filter(s=>s.family==='forecast')])}`;
  return `<div class="legend legend-wrap">${series.filter(s=>s.family!=='forecast'&&s.family!=='published').map(label).join('')}</div>${group('forecast',typeof forecastLegend==='string'?forecastLegend:'Forecast')}${group('published',publishedLegend||'Published forecast')}`;
 }
 if(familyLegend){
  const item=(s,family)=>`<label${s.key==='shortage_mw'?' class="legend-shortage"':''}><input type="checkbox" data-toggle-series="${s.key}"${family?' data-series-family="'+family+'"':''} ${s.defaultVisible===false?'':'checked'}>${swatch(s)}<span data-series-label="${esc(s.key)}" tabindex="0">${icon(s)}${esc(s.name)}</span></label>`;
  const master=(family,label,items)=>`<label class="family-legend-master"><input type="checkbox" data-toggle-family="${family}" ${items.every(s=>s.defaultVisible!==false)?'checked':''}>${esc(label||'All sources')}</label>`;
  if(Array.isArray(familyLegend)){
   const groups=familyLegend.map(({family,label})=>{
    const items=series.filter(s=>s.family===family);
    return items.length?`<fieldset class="source-legend-group"><legend>${master(family,label,items)}</legend>${items.map(s=>item(s,family)).join('')}</fieldset>`:'';
   }).join('');
   const other=series.filter(s=>!familyLegend.some(group=>group.family===s.family));
   return `<div class="legend">${groups}${other.map(s=>item(s)).join('')}</div>`;
  }
  const {family,label}=familyLegend,items=series.filter(s=>s.family===family);
  return `<div class="legend family-legend">${master(family,label,items)}<div class="family-legend-items">${items.map(s=>item(s,family)).join('')}</div></div>`;
 }
 if(!balanceLegend){const legendSeries=series.filter(s=>s.key!=='shortage_mw').concat(series.filter(s=>s.key==='shortage_mw'));return `<div class="legend${wrapLegend?' legend-wrap':''}">${legendSeries.map(s=>`<label${s.key==='shortage_mw'?' class="legend-shortage"':''}><input type="checkbox" data-toggle-series="${s.key}" ${s.defaultVisible===false?'':'checked'}>${swatch(s)}<span data-series-label="${esc(s.key)}" tabindex="0">${icon(s)}${esc(s.name)}</span></label>`).join('')}</div>`;}
 const sources=[...new Set(series.map(s=>s.source).filter(Boolean))];
 const visible=s=>s.defaultVisible!==false;
 const master=(family,label)=>{const items=series.filter(s=>s.family===family),checked=items.filter(visible).length;return `<label><input type="checkbox" data-toggle-family="${family}" ${checked===items.length?'checked':''}>${label}</label>`};
 const rows=sources.map(source=>`<div class="dispatch-legend-row">${['generation','demand'].map(family=>{const item=series.find(s=>s.source===source&&s.family===family&&!s.legendOnly);return item?`<label><input type="checkbox" data-toggle-series="${item.key}" data-series-family="${family}" ${visible(item)?'checked':''}>${swatch(item)}<span data-series-label="${esc(item.key)}" tabindex="0">${icon(item)}${esc(item.name)}</span></label>`:'<span></span>'}).join('')}</div>`).join('');
 const extras=series.filter(s=>s.legendOnly);
 const extraLabel=s=>`<label><input type="checkbox" data-toggle-series="${s.key}" data-series-family="${s.family}" ${visible(s)?'checked':''}>${swatch(s)}<span data-series-label="${esc(s.key)}" tabindex="0">${icon(s)}${esc(s.name)}</span></label>`;
 const extraColumn=family=>`<div class="dispatch-legend-extra-column">${extras.filter(s=>s.family===family).map(extraLabel).join('')}</div>`;
 return `<div class="legend dispatch-legend"><div class="dispatch-legend-master">${master('generation','All generation')}${master('demand','All demand')}</div><div class="dispatch-legend-rows">${rows}</div>${extras.length?`<div class="dispatch-legend-extras">${extraColumn('generation')}${extraColumn('demand')}</div>`:''}</div>`;
}
function chart(rows,series,options={}){
 const scope=options.key||((typeof location==='undefined'?'overview':location.hash.slice(1)||'overview')+':'+(options.styleSetting||series[0]?.key||'chart'));
 series=series.map(item=>({...item,...(item.source&&item.source!=='selected'?{dashArray:comparisonStyle(item.source).dash+(item.family==='demand'?' 1 3':'')}:{}),defaultVisible:chartVisibility.has(scope+'|'+item.key)?chartVisibility.get(scope+'|'+item.key):item.defaultVisible}));
 const unit=options.unit||'MW';
 const selectedStyle=options.styleSetting==='dispatch'?dispatchChartStyle:options.styleSetting==='shed'?shedChartStyle:options.styleSetting==='en-curve'?enCurveChartStyle:null;
 const plotSeries=series.map(item=>({...item,hatch:false,bar:selectedStyle?(!item.pointsOnly&&!item.fixedLine&&selectedStyle==='bar'):item.bar}));
 const hasSecondary=plotSeries.some(item=>item.axis==='right');
 const W=options.width||(window.innerWidth<600?420:800),H=options.height||250,L=window.innerWidth<600?96:58,R=hasSecondary?76:options.rightMargin??(window.innerWidth<600?28:15),T=hasSecondary?26:14,B=32,visibleForScale=plotSeries.filter(item=>item.defaultVisible!==false),scale=chartScale(rows,visibleForScale.filter(item=>item.axis!=='right'));
 const secondary=visibleForScale.filter(item=>item.axis==='right'),secondaryValues=rows.flatMap(row=>secondary.map(item=>row[item.key])).filter(Number.isFinite);
 const waterMin=secondaryValues.length?Math.min(...secondaryValues):0,waterMax=secondaryValues.length?Math.max(...secondaryValues):1;
 const waterPadding=Math.max((waterMax-waterMin)*.1,.02),rightMin=Math.max(0,waterMin-waterPadding),rightMax=waterMax+waterPadding;
 const rightY=value=>H-B-(value-rightMin)/(rightMax-rightMin)*(H-T-B);
 const x=r=>L+(options.xKey?r[options.xKey]:parseInt(r.time)*60+parseInt(r.time.slice(3)))/(options.xMax||1380)*(W-L-R),y=v=>H-B-(v-scale.min)/(scale.max-scale.min)*(H-T-B);
 const id="plot-"+(++chartId); chartData.set(id,{rows,series:plotSeries,x,y,plotBounds:{left:L,right:W-R,top:T,bottom:H-B},width:W,height:H,unit,scope,syncGroup:options.syncGroup,comparisonTimeline:options.comparisonTimeline,contextLabel:options.contextLabel||'Bangladesh time',redraw:dimensions=>chart(rows,series,{...options,...dimensions}),enCurve:options.styleSetting==='en-curve'}); const daylightDate=options.date||(typeof location!=='undefined'&&location.hash==='#realtime'?(currentDayData?.today_date||currentDayData?.date):data?.date); let body=(!options.xKey||options.comparisonTimeline)?window.BEGDDaylight?.bands(daylightDate,{left:L,right:W-R,top:T,bottom:H-B,maxMinute:options.xMax||1380})||'':'';body+=`<text class="chart-axis-unit" x="${L-8}" y="${T-6}" text-anchor="end">${esc(unit)}</text>`;for(let i=0;i<=4;i++){const v=scale.min+(scale.max-scale.min)*i/4;body+=`<line class="axis" data-tick-line="${i}" x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}"/><text data-tick-label="${i}" x="${L-8}" y="${y(v)+4}" text-anchor="end">${fmt(v,2)}</text>`}
 if(secondary.length){
  body+=`<text x="${L-8}" y="${T-10}" text-anchor="end">${esc(unit)}</text>`;
  body+=`<g class="chart-secondary-axis" aria-label="${esc(secondary[0].name)} · right axis (${esc(secondary[0].unit)})"><text x="${W-R+9}" y="${T-10}">${esc(secondary[0].unit)}</text>`;
  if(secondaryValues.length)for(let i=0;i<=4;i++){
   const value=rightMin+(rightMax-rightMin)*i/4;
   body+=`<text x="${W-R+9}" y="${rightY(value)+4}">${fmt(value,2)}</text>`;
  }
  body+='</g>';
 }
 if(options.comparisonTimeline){
  const midnight=x({minute:1440});
  body+=`<line class="chart-day-boundary" x1="${midnight}" x2="${midnight}" y1="${T}" y2="${H-B}" stroke="var(--muted)" stroke-width="2" stroke-dasharray="5 4" pointer-events="none"><title>Midnight Bangladesh time</title></line>`;
 }
 for(const tick of options.xTicks||[]){body+=`<text x="${x(tick)}" y="${H-7}" text-anchor="middle">${esc(tick.label)}</text>`;}
 if(!options.xTicks)for(const h of (window.innerWidth<600?[0,8,16,23]:[0,6,12,18,23]))body+=`<text x="${x({time:String(h).padStart(2,'0')+':00'})}" y="${H-7}" text-anchor="middle">${String(h).padStart(2,'0')}:00</text>`;
 const bars=plotSeries.filter(s=>s.bar),barWidth=bars.length>1?Math.min(7,(W-L-R)/(rows.length-1)/bars.length):10;
 for(const item of plotSeries){
  const seriesY=item.axis==='right'?rightY:y,seriesUnit=item.unit||unit;
  body+=`<g data-series="${item.key}"${item.defaultVisible===false?' style="display:none"':''}>`;
  if(item.bar){
   const barIndex=bars.indexOf(item),offset=(barIndex-(bars.length-1)/2)*barWidth;
   for(const [rowIndex,row] of rows.entries()){
    const value=row[item.key];if(!Number.isFinite(value))continue;
    body+=`<rect data-row-index="${rowIndex}" x="${x(row)+offset-barWidth/2}" y="${seriesY(value)}" width="${Math.max(1,barWidth-0.7)}" height="${Math.max(0,H-B-seriesY(value))}" rx="1" fill="${item.color}"><title>${row.label||row.time}: ${fmt(value,2)} ${esc(seriesUnit)}</title></rect>`;
   }
  }else{
   // Explicit missing readings break the line. Sparse rows may belong to another series.
   const segments=[[]];
   for(const row of rows){
    if(Number.isFinite(row[item.key]))segments.at(-1).push(`${x(row)},${seriesY(row[item.key])}`);
    else if((item.axis==='right'||options.preserveGaps)&&(!options.sparseRows||Object.hasOwn(row,item.key))&&segments.at(-1).length)segments.push([]);
   }
   if(!item.pointsOnly||item.connectPoints)for(const points of segments.filter(segment=>segment.length))body+=`<polyline fill="none" stroke="${item.color}" stroke-width="2.5" stroke-dasharray="${seriesDash(item)}" ${item.dot?'stroke-linecap="round"':''} points="${points.join(' ')}"/>`;
   for(const [rowIndex,row] of rows.entries()){
    if(!Number.isFinite(row[item.key])||item.noMarkers)continue;
    body+=seriesMarker(item,x(row),seriesY(row[item.key]),item.pointRadius??(item.pointsOnly?5:3),`data-row-index="${rowIndex}"`,`${item.name}, ${row.label||row.time}: ${fmt(row[item.key],2)} ${seriesUnit}`);
   }
  }
  body+='</g>';
 }
 rows.forEach((r,i)=>{const left=i===0?L:(x(rows[i-1])+x(r))/2,right=i===rows.length-1?W-R:(x(r)+x(rows[i+1]))/2;body+=`<rect class="chart-hit" data-point="${i}" x="${left}" y="${T}" width="${right-left}" height="${H-T-B}" fill="transparent" tabindex="0" role="button" aria-label="${esc(r.label||r.time)}: ${esc(series.map(s=>s.name+": "+fmt(r[s.key],2)+" "+(s.unit||unit)).join(", "))}"/>`});
 const styleControl=selectedStyle?`<div class="dispatch-chart-style"><label>Chart style <select data-chart-style="${options.styleSetting}">${options.styleSetting==='en-curve'?`<option value="area" ${selectedStyle==='area'?'selected':''}>Stacked area</option><option value="line" ${selectedStyle==='line'?'selected':''}>Line chart</option>`:`<option value="line" ${selectedStyle==='line'?'selected':''}>Line chart</option><option value="bar" ${selectedStyle==='bar'?'selected':''}>Bar chart</option>`}</select></label></div>`:'';
 return `<div class="interactive-chart${options.styleSetting==='en-curve'?' en-curve-chart':''}" data-chart="${id}"${options.syncGroup?' data-sync-group="'+esc(options.syncGroup)+'"':''}>${styleControl}<svg class="chart" ${options.stretch?'preserveAspectRatio="none"':''} viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(series.map(s=>s.name).join(" and "))} in ${hasSecondary?'MW and ft MSL':unit==='%'?'percent':unit==='MW'?'megawatts':esc(unit)}"><title>${esc(series.map(s=>s.name).join(" and "))} in ${hasSecondary?'MW and ft MSL':unit}</title>${body}<line class="chart-cursor" y1="${T}" y2="${H-B}" hidden/></svg><div class="chart-tooltip" role="status" hidden></div>${(!options.xKey||options.comparisonTimeline)?window.BEGDDaylight?.legend(daylightDate,{days:options.comparisonTimeline?2:1})||'':''}${chartLegend(plotSeries,options.balanceLegend,options.wrapLegend,options.familyLegend,options.forecastLegend,options.publishedLegend)}<p class="chart-help"><span class="chart-mouse-help">Hover or focus the chart for values. Use the legend to select series.</span><span class="chart-touch-help">Tap the chart, then drag sideways to explore values. Tap outside to close.</span></p></div>`;

}
const panel=(title,subtitle,body,tag='MW')=>`<section class="panel"><div class="panel-head"><div><h2${title==='Reported load shedding'?' id="load-shedding-title" tabindex="-1"':''}>${title}</h2>${subtitle?`<p>${subtitle}</p>`:''}</div><span class="tag">${tag}</span></div>${body}</section>`;
function fuelStrip(report,label){return `<div class="fuel-report-chart"><div class="comparison-strip-label">${label} · ${report.date}</div>${fuelMixVisualization(report)}<div class="fuel-tooltip" role="status" hidden></div></div>`}
const fuelShareValue=share=>share>0&&share<.001?'<0.1':fmt(share*100,1);
function fuelMixVisualization(report,style=fuelMixStyle){
 const entries=Object.entries(report.fuels).filter(([,value])=>value>0),total=report.summary.energy_mwh;
 if(style==='bar')return '<div class="composition-strip fuel-mix-bar" role="group" aria-label="Fuel mix as a stacked bar">'+entries.map(([fuel,value])=>{const share=value/total;return '<div class="fuel-mix-segment" data-fuel="'+esc(fuel)+'" data-share="'+share+'" data-energy="'+value+'" tabindex="0" role="button" aria-label="'+esc(fuel)+': '+esc(fuelShareValue(share))+'%, '+fmt(value,1)+' MWh" style="width:'+share*100+'%;background:'+colors[fuel]+'"></div>'}).join('')+'</div>';
 const cx=72,cy=72,radius=62,circumference=2*Math.PI*radius;
 if(style==='ring'){
  let offset=0;const arcs=entries.map(([fuel,value])=>{const share=value/total,length=share*circumference,arc='<circle class="fuel-ring-segment fuel-mix-segment" data-fuel="'+esc(fuel)+'" data-share="'+share+'" data-energy="'+value+'" tabindex="0" role="button" aria-label="'+esc(fuel)+': '+esc(fuelShareValue(share))+'%, '+fmt(value,1)+' MWh" cx="'+cx+'" cy="'+cy+'" r="'+radius+'" fill="none" stroke="'+colors[fuel]+'" stroke-width="25" stroke-dasharray="'+length+' '+circumference+'" stroke-dashoffset="'+(-offset*circumference)+'" transform="rotate(-90 72 72)"/>';offset+=share;return arc}).join('');
  return '<svg class="fuel-mix-chart fuel-mix-ring" viewBox="0 0 144 144" role="group" aria-label="Fuel mix ring chart">'+arcs+'<text x="72" y="69" text-anchor="middle" class="fuel-ring-label">TOTAL</text><text x="72" y="84" text-anchor="middle" class="fuel-ring-value">100%</text></svg>';
 }
 let angle=-Math.PI/2;const slices=entries.map(([fuel,value])=>{const share=value/total,end=angle+share*Math.PI*2,x1=cx+radius*Math.cos(angle),y1=cy+radius*Math.sin(angle),x2=cx+radius*Math.cos(end),y2=cy+radius*Math.sin(end),path='M '+cx+' '+cy+' L '+x1+' '+y1+' A '+radius+' '+radius+' 0 '+(share>0.5?1:0)+' 1 '+x2+' '+y2+' Z';angle=end;return '<path class="fuel-mix-segment" data-fuel="'+esc(fuel)+'" data-share="'+share+'" data-energy="'+value+'" tabindex="0" role="button" aria-label="'+esc(fuel)+': '+esc(fuelShareValue(share))+'%, '+fmt(value,1)+' MWh" d="'+path+'" fill="'+colors[fuel]+'" stroke="var(--bg)" stroke-width="1"/>'}).join('');
 return '<svg class="fuel-mix-chart fuel-mix-pie" viewBox="0 0 144 144" role="group" aria-label="Fuel mix pie chart">'+slices+'</svg>';
}
function showFuelTooltip(segment){
 const chart=segment.closest('.fuel-report-chart'),tooltip=chart?.querySelector('.fuel-tooltip');
 if(!tooltip)return;
 const averageMw=Number(segment.dataset.energy)/24,averagePower=averageMw<1?fmt(averageMw*1000,0)+' kW':fmt(averageMw,1)+' MW';
 tooltip.innerHTML='<strong>'+esc(segment.dataset.fuel)+'</strong><span>'+esc(fuelShareValue(Number(segment.dataset.share)))+'%</span><span>'+fmt(Number(segment.dataset.energy),1)+' MWh / day</span><span class="fuel-tooltip-average">'+averagePower+' average over 24 h</span>';
 tooltip.hidden=false;
}
document.addEventListener('pointerover',event=>{const segment=event.target.closest?.('.fuel-mix-segment');if(segment)showFuelTooltip(segment)});
document.addEventListener('pointerout',event=>{const segment=event.target.closest?.('.fuel-mix-segment'),next=event.relatedTarget?.closest?.('.fuel-mix-segment');if(segment&&(!next||next.closest('.fuel-report-chart')!==segment.closest('.fuel-report-chart'))){const tooltip=segment.closest('.fuel-report-chart')?.querySelector('.fuel-tooltip');if(tooltip)tooltip.hidden=true}});
document.addEventListener('focusin',event=>{const segment=event.target.closest?.('.fuel-mix-segment');if(segment)showFuelTooltip(segment)});
document.addEventListener('focusout',event=>{const segment=event.target.closest?.('.fuel-mix-segment'),next=event.relatedTarget?.closest?.('.fuel-mix-segment');if(segment&&(!next||next.closest('.fuel-report-chart')!==segment.closest('.fuel-report-chart'))){const tooltip=segment.closest('.fuel-report-chart')?.querySelector('.fuel-tooltip');if(tooltip)tooltip.hidden=true}});
function overviewSnapshotMarkup(){
 const previous=chartId;
 try{return overview();}
 finally{for(let id=previous+1;id<=chartId;id++)chartData.delete('plot-'+id);chartId=previous;}
}
const energyShareSeries=[{key:'import_dependence_pct',name:'Import dependence (%)',color:'#347baf'},{key:'renewable_share_pct',name:'Renewable share (%)',color:'#36a77b'},{key:'clean_energy_share_pct',name:'Clean energy share (%)',color:colors.Nuclear}];
const energyShareTitle='Import dependence (%), renewable share (%) & clean energy share (%)';
const energyCurveSourceName=source=>String(source.name||source.key||'').trim().toLowerCase().replace(/[^a-z0-9]/g,'');
const energyCurveImport=source=>/hvdc|adani|tripura|nepal|import|india/.test(energyCurveSourceName(source));
const energyCurveLegend=[{family:'generation',label:'All generation sources'},{family:'imports',label:'All import sources'}];
function overviewEnergyCompositionCharts(){
 const curve=data.en_curve,sources=(curve?.sources||[]).filter(source=>source.key!=='shortage_mw'),sourceGroups=new Map(),importKeys=[];
 for(const source of sources){
  const label=String(source.name||source.key||'').trim(),normalized=energyCurveSourceName(source);
  if(energyCurveImport(source)){importKeys.push(source.key);continue;}
  const category=normalized.includes('gas')?'Gas':/hfo|hsd|liquid|diesel|furnaceoil|heavyoil/.test(normalized)?'Liquid fuel':normalized.includes('coal')?'Coal':normalized.includes('hydro')?'Hydro':normalized.includes('solar')?'Solar':normalized.includes('wind')?'Wind':normalized.includes('nuclear')?'Nuclear':label;
  if(!sourceGroups.has(category))sourceGroups.set(category,[]);
  sourceGroups.get(category).push(source.key);
 }
 const order=['Gas','Liquid fuel','Coal','Hydro','Solar','Wind','Nuclear'];
 const entries=[...sourceGroups].sort(([a],[b])=>{const ai=order.indexOf(a),bi=order.indexOf(b);return (ai<0?order.length:ai)-(bi<0?order.length:bi)||a.localeCompare(b)});
 const palette={Gas:colors.Gas,'Liquid fuel':colors.LiquidFuel,Coal:colors.Coal,Hydro:colors.Hydro,Solar:colors.Solar,Wind:colors.Wind,Nuclear:'#b07aa1'};
 const fallbackColors=['#e15759','#36a77b','#c48722','#76b7b2'];
 const fuelSeries=entries.map(([name],index)=>({key:'fuel_type_'+index,name,color:palette[name]||fallbackColors[index%fallbackColors.length],family:'fuel'}));
 const groupValue=(row,name)=>{const keys=sourceGroups.get(name)||[];return keys.length&&keys.every(key=>Number.isFinite(row[key]))?keys.reduce((sum,key)=>sum+row[key],0):null};
 const shareSourcesAvailable=importKeys.length>0&&['Hydro','Solar','Wind'].every(name=>sourceGroups.has(name));
 const rows=(curve?.hourly||[]).map(row=>{
  const total=Number.isFinite(row.total_generation_mw)?row.total_generation_mw:null;
  const imported=importKeys.length&&importKeys.every(key=>Number.isFinite(row[key]))?importKeys.reduce((sum,key)=>sum+row[key],0):null;
  const renewableValues=['Hydro','Solar','Wind'].map(name=>groupValue(row,name));
  const renewable=renewableValues.every(Number.isFinite)?renewableValues.reduce((sum,value)=>sum+value,0):null;
  const nuclear=sourceGroups.has('Nuclear')?groupValue(row,'Nuclear'):0;
  const output={time:row.time,import_dependence_pct:total>0&&Number.isFinite(imported)?imported/total*100:null,renewable_share_pct:total>0&&Number.isFinite(renewable)?renewable/total*100:null,clean_energy_share_pct:total>0&&Number.isFinite(renewable)&&Number.isFinite(nuclear)?(renewable+nuclear)/total*100:null};
  fuelSeries.forEach((series,index)=>{output[series.key]=groupValue(row,entries[index][0])});
  return output;
 });
 const date=shortDate(curve?.date||data.date),xTicks=[{time:'00:00',label:'00:00'},{time:'06:00',label:'06:00'},{time:'12:00',label:'12:00'},{time:'18:00',label:'18:00'},{time:'24:00',label:'24:00'}];
 const hasFuelData=rows.some(row=>fuelSeries.some(series=>Number.isFinite(row[series.key])));
 const hasShareData=shareSourcesAvailable&&rows.some(row=>Number.isFinite(row.import_dependence_pct)||Number.isFinite(row.renewable_share_pct));
 const fuelBody=hasFuelData?chart(rows,fuelSeries,{unit:'MW',xMax:1440,xTicks,rightMargin:36,preserveGaps:true,key:'overview:energy-composition-fuels',familyLegend:{family:'fuel',label:'All fuel types'}}):'<p class="note">Half-hourly generation by fuel type is unavailable in this report.</p>';
 const shareBody=hasShareData?chart(rows,energyShareSeries,{unit:'%',xMax:1440,xTicks,rightMargin:36,preserveGaps:true,key:'overview:energy-composition-shares'}):'<p class="note">Complete half-hourly import and renewable readings are unavailable in this report.</p>';
 return `<div class="grid realtime-grid energy-composition-charts">${panel('Generation by fuel type',`Half-hourly workbook output · ${esc(date)} · imports are excluded from the fuel series`,fuelBody,'MW · BST')}${panel(energyShareTitle,`Half-hourly report share of total generation, including imports · Import dependence = imports / total generation · Renewable share = (domestic hydro + solar + wind) / total generation · Clean energy share = (domestic hydro + solar + wind + nuclear) / total generation · Imported renewables are not classified · ${esc(date)}`,shareBody,'%')}</div>`;
}
function overview(){
 const s=data.summary,sources=comparisonSources(),dispatch=comparedRows(data.hourly,sources,[{key:'demand_mw',name:'Demand'},{key:'generation_mw',name:'Generation'}]),shed=comparedRows(data.hourly,sources,[{key:'shed_mw',name:'Load shedding',bar:true}]);
 const previousForecastRows=previousForecastReport?.forecast?.date===data.date?(previousForecastReport.forecast.demand_hourly||[]):[];
 const gridByTime=new Map((data.grid_generation||[]).map(point=>[point.time,point]));
 const forecastByTime=new Map(previousForecastRows.map(point=>[point.time,point]));
 const dispatchRowsByTime=new Map(dispatch.rows.map(row=>[row.time,row]));
 for(const point of [...(data.grid_generation||[]),...previousForecastRows])if(!dispatchRowsByTime.has(point.time))dispatchRowsByTime.set(point.time,{time:point.time,...Object.fromEntries(dispatch.series.map(item=>[item.key,null])),demand_mw:null,generation_mw:null});
 const dispatchRows=[...dispatchRowsByTime.values()].sort((a,b)=>a.time.localeCompare(b.time)).map(row=>{const grid=gridByTime.get(row.time),forecast=forecastByTime.get(row.time);return {...row,east_grid_mw:grid?.east_grid_mw??null,west_grid_mw:grid?.west_grid_mw??null,forecasted_demand_mw:forecast?.demand_mw??null}});
 const dispatchSeries=[{key:'demand_mw',name:'Demand · selected day',color:'#c48722',family:'demand',source:'selected',dash:true},{key:'generation_mw',name:'Generation · selected day',color:'#1976b9',family:'generation',source:'selected'},
  ...(data.grid_generation?.length?[{key:'east_grid_mw',name:'East grid generation',color:'#50a57a',family:'generation',source:'selected',legendOnly:true,fixedLine:true},{key:'west_grid_mw',name:'West grid generation',color:'#a178c2',family:'generation',source:'selected',legendOnly:true,fixedLine:true}]:[]),
  ...(previousForecastRows.length?[{key:'forecasted_demand_mw',name:'Forecasted demand · previous day file',color:'#df6f9b',family:'demand',source:'selected',legendOnly:true,defaultVisible:true,pointsOnly:true,connectPoints:true,dash:true,dot:true,pointRadius:2.5}]:[]),
  ...dispatch.series];
 const shedSeries=[{key:'shed_mw',name:'Load shedding · selected day',color:'#b95442',bar:true,dash:true},...shed.series.map(series=>({...series,bar:true}))];
 const fuelSources=sources.map(([day,report])=>[day.startsWith('custom_')?'Custom operating date':dayLabel(day),report]);
 const fuelKey=Object.entries(data.fuels).map(([f,v])=>'<div>'+legendSwatch({name:f,color:colors[f],area:true})+'<span>'+esc(f)+'</span><strong>'+(v==null?'—':esc(fuelShareValue(v/s.energy_mwh)))+(v==null?'':'<small>%</small>')+'</strong></div>').join('');
 return `<div id="daily-grid-briefing" class="briefing-loading" role="status" aria-live="polite">Loading daily briefing…</div><div class="dispatch-layout"><section class="dispatch-main"><div class="dispatch-heading"><span class="section-number">01 / SYSTEM DISPATCH</span><span class="tag">MW · BST</span></div><h2 class="dispatch-title" id="demand-generation-title" tabindex="-1">Demand and generation</h2>${chart(dispatchRows,dispatchSeries,{balanceLegend:true,styleSetting:'dispatch',key:'overview:dispatch'})}${(data.quality_notes||[]).filter(note=>note.startsWith('L-Curve omitted:')).map(note=>'<p class="note" role="note">'+esc(note)+'</p>').join('')}<div class="dispatch-bottom"><span>00:00 — 23:00</span><p>Generation: ${esc(data.report_name||data.source_file||'daily report')} · P4 (actual) and L-Curve (East/West layers). Demand: P4 (actual) and ${previousForecastReport?esc(previousForecastReport.report_name||previousForecastReport.source_file||'previous day file')+' · Forecast (forecast for '+esc(data.date)+')':'Forecast · previous day file, when available'}.</p></div>${gridAreaInformation}</section><aside class="dispatch-readings"><div class="section-number">DAILY TOTALS & PEAKS</div>${metric("Evening peak demand",fmt(s.peak_demand_mw),"MW",eveningPeakNote(data))}${metric("Peak generation",fmt(s.peak_generation_mw),"MW","Includes cross-border imports")}${metric("Energy not served",fmt(s.unserved_mwh==null?null:s.unserved_mwh/1000,2),"GWh","Published daily energy total")}${metric("Energy generated",fmt(s.energy_mwh/1000,2),"GWh","Published total · including imports")}</aside></div><div class="energy-band"><div class="fuel-mix-heading"><div class="section-number">02 / ENERGY COMPOSITION</div><h2 id="fuel-mix-title" tabindex="-1">Fuel mix</h2>${window.BEGDMetricMethods?.render('Fuel mix',{report:data})||''}<p>Share of reported daily energy</p><div class="dispatch-chart-style fuel-chart-style"><label>Chart style <select id="fuel-mix-style" aria-label="Fuel mix chart style"><option value="bar" ${fuelMixStyle==="bar"?"selected":""}>Stacked bar</option><option value="pie" ${fuelMixStyle==="pie"?"selected":""}>Pie chart</option><option value="ring" ${fuelMixStyle==="ring"?"selected":""}>Ring chart</option></select></label></div></div><div class="composition"><div class="fuel-composition-row ${fuelMixStyle==="bar"?"is-bar":"is-circular"}"><div class="composition-key">${fuelKey}</div><div class="fuel-report-charts ${fuelMixStyle==="bar"?"is-bar":"is-circular"}">${fuelStrip(data,'Selected day')}${fuelSources.map(([label,report])=>fuelStrip(report,label)).join('')}</div></div></div></div>${overviewEnergyCompositionCharts()}<div class="grid lower-grid">${panel("Reported load shedding","Power curtailed at each published reading",chart(shed.rows,shedSeries,{styleSetting:'shed',key:'overview:shed'}))}${panel("Operating statistics","",`<div class="operating-stat"><div class="context-reading"><span>Maximum temperature</span><strong>${fmt(s.temperature_c,1)} °C</strong></div>${window.BEGDMetricMethods?.render('Maximum temperature',{report:data})||''}</div><div class="operating-stat"><div class="context-reading" id="import-dependence-title" tabindex="-1"><span>Imported energy share</span><strong>${fmt(s.import_mwh==null?null:s.import_mwh/s.energy_mwh*100,1)}%</strong></div>${window.BEGDMetricMethods?.render('Imported energy share',{report:data})||''}</div><div class="operating-stat"><div class="context-reading"><span>Generating units</span><strong>${fmt(plantUnits().length)}</strong></div>${window.BEGDMetricMethods?.render('Generating units',{report:data})||''}</div><div class="operating-stat"><div class="context-reading region-names"><span>Operating regions</span><strong>${esc(data.regions.map(region=>region.name).join(', '))}</strong></div>${window.BEGDMetricMethods?.render('Operating regions',{report:data})||''}</div>`,`REPORT NOTES`)}</div><section class="panel full icon-references" aria-labelledby="icon-references-title"><h2 id="icon-references-title">References</h2><details><summary>Icon references</summary><p>Generation type icons created by the credited authors on Flaticon.</p><div>
 <a href="https://www.flaticon.com/free-icons/coal">Coal · Magnific</a>
 <a href="https://www.flaticon.com/free-icons/solar-panel">Solar panel · Mutualism</a>
 <a href="https://www.flaticon.com/free-icons/nuclear">Nuclear · Magnific</a>
 <a href="https://www.flaticon.com/free-icons/gas-factory">Gas factory · Andy Horvath</a>
 <a href="https://www.flaticon.com/free-icons/hydroelectric-power-station">Hydroelectric power station · Iconfromus</a>
 <a href="https://www.flaticon.com/free-icons/wind-turbine">Wind turbine · Magnific</a>
 <a href="https://www.flaticon.com/free-icons/diesel">Diesel (HSD) · Iconjam</a>
 <a href="https://www.flaticon.com/free-icons/combustion">Combustion (HFO) · alekseyvanin</a></div></details></section>`
}
let selectedPlantName=null,plantSort={key:'peak',direction:'desc'},plantFilters={},plantStatusFilter='all';
const normalizedPlantName=name=>String(name||'').toLowerCase().replace(/[^a-z0-9]+/g,'');
const basePlantName=name=>normalizedPlantName(name).replace(/(?:gas|hsd|hfo|diesel|coal)$/,'');
function matchPlant(items,name){return items?.find(item=>normalizedPlantName(item.name)===normalizedPlantName(name))||items?.find(item=>basePlantName(item.name)===basePlantName(name))}
function plantUnits(){return data.plant_units?.length?data.plant_units:data.plants.map(plant=>({...plant,status:plant.peak_mw>0?'running':'no-output',hourly:[]}))}
function plantTableValue(plant,key){
 const p2=matchPlant(data.plants,plant.name),forecast=matchPlant(data.forecast?.plants,plant.name);
 if(key==='fuel')return plant.fuel??forecast?.fuel??'—';
 if(key==='region')return p2?.region??plant.region??'—';
 if(key==='producer')return plant.producer??forecast?.producer??p2?.producer??'—';
 if(key==='installed')return plant.installed_capacity_mw??p2?.installed_capacity_mw??forecast?.capacity_mw??null;
 if(key==='present')return plant.present_capacity_mw??p2?.present_capacity_mw??p2?.capacity_mw??null;
 if(key==='peak')return plant.peak_generation_mw??plant.peak_mw??null;
 return plant.name;
}
const plantColumns=[['name','Name'],['fuel','Fuel'],['region','Region'],['producer','Producer'],['installed','Installed cap.'],['present','Present cap.'],['peak','Peak gen. today']];
let currentPlantMap=null;
function plantMapPanel(){return `<section class="panel full plant-map-panel"><div class="panel-head"><div><h2>Power plant locations</h2><p>Plants in the selected report · hover, focus or tap a marker for plant information</p></div></div><p class="note" id="plant-map-summary" role="status">Loading reviewed plant locations…</p><div class="plant-map-layout"><div class="geomap-viewport"><div class="plant-map-frame" id="plant-map-frame"><p class="plant-map-loading">Loading Bangladesh boundary…</p></div><div class="map-controls" aria-label="Plant map controls"><button type="button" data-plant-map-zoom="in" aria-label="Zoom in on power plants">+</button><button type="button" data-plant-map-zoom="out" aria-label="Zoom out on power plants">−</button><button type="button" data-plant-map-reset>Reset</button></div></div><aside class="plant-map-sidebar" id="plant-map-sidebar" aria-live="polite"></aside></div><div class="plant-map-key" id="plant-map-key" aria-label="Plant map fuel colors"></div><p class="plant-map-attribution">Locations: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors · ODbL</a> and reviewed coordinates. Boundaries: <a href="https://github.com/ifahimreza/bangladesh-geojson" target="_blank" rel="noopener">bangladesh-geojson</a> / <a href="https://www.geoboundaries.org/" target="_blank" rel="noopener">geoBoundaries · CC BY 4.0</a>. Only points inside Bangladesh are displayed. Shared sites use a common location.</p></section>`}
async function setupPlantMap(){
 const frame=$('#plant-map-frame');if(!frame)return;
 try{
  const controller=await window.BEGDPlantMap.create({frame,sidebar:$('#plant-map-sidebar'),summary:$('#plant-map-summary'),legend:$('#plant-map-key'),columns:plantColumns,getValue:plantTableValue,getEnergy:plant=>plant.energy_mwh??matchPlant(data.plants,plant.name)?.energy_mwh??null,onDetails:name=>{selectedPlantName=name;updatePlants();document.querySelector('.plant-expanded')?.scrollIntoView({behavior:'smooth',block:'start'})}});
  if(!frame.isConnected||!controller)return;currentPlantMap=controller;controller.update(filteredPlantRows());
 }catch(error){if(frame.isConnected){frame.innerHTML='<p class="plant-map-loading">Plant locations could not be loaded. The plant table below is still available.</p>';$('#plant-map-summary').textContent='Map unavailable';}console.error(error)}
}
function filteredPlantRows(){return plantUnits().filter(plant=>(plantStatusFilter==='all'||plant.status===plantStatusFilter)&&plantColumns.every(([key])=>String(plantTableValue(plant,key)??'').toLowerCase().includes((plantFilters[key]||'').trim().toLowerCase())))}
function plants(){const units=plantUnits();return `${plantMapPanel()}<section id="plant-output-title" class="panel full plants-panel" tabindex="-1"><div class="panel-head"><div><h2>Power plants <span class="plant-table-hint">(click to know more)</span></h2><p>Generating units in the report · click a row to see plant details and hourly output</p></div><span class="tag">${units.length} GENERATING UNITS</span></div><div class="plant-table-toolbar"><div class="plant-filters" id="plant-status-filter" role="group" aria-label="Filter units by output"><button type="button" class="plant-filter${plantStatusFilter==='all'?' active':''}" data-status="all" aria-pressed="${plantStatusFilter==='all'}">All</button><button type="button" class="plant-filter${plantStatusFilter==='running'?' active':''}" data-status="running" aria-pressed="${plantStatusFilter==='running'}">Online</button><button type="button" class="plant-filter${plantStatusFilter==='no-output'?' active':''}" data-status="no-output" aria-pressed="${plantStatusFilter==='no-output'}">Offline units</button></div><p class="count" id="plant-count"></p></div><div class="table-wrap plant-table-wrap" tabindex="0" role="region" aria-label="Scrollable power plant table"><table class="plant-table" aria-label="Power plants"><thead><tr>${plantColumns.map(([key,label])=>`<th class="${['installed','present','peak'].includes(key)?'num':''}"><button type="button" class="plant-sort" data-sort="${key}" aria-label="Sort by ${label}">${label}<span aria-hidden="true">${plantSort.key===key?(plantSort.direction==='asc'?'↑':'↓'):'↕'}</span></button></th>`).join('')}</tr><tr class="plant-filter-row">${plantColumns.map(([key,label])=>`<th><input type="search" data-filter="${key}" aria-label="Filter ${label}" placeholder="Filter ${label.toLowerCase()}" value="${esc(plantFilters[key]||'')}"></th>`).join('')}</tr></thead><tbody id="plant-rows"></tbody></table></div><p class="note">Capacity and peak generation are shown in MW. Hourly output, peak, and daily energy come from the report’s GenLog readings.</p></section>`}
function updatePlants(){
 const units=plantUnits();
 let rows=filteredPlantRows();
 rows.sort((a,b)=>{const av=plantTableValue(a,plantSort.key),bv=plantTableValue(b,plantSort.key);const cmp=typeof av==='number'&&typeof bv==='number'?av-bv:String(av??'').localeCompare(String(bv??''),undefined,{numeric:true,sensitivity:'base'});return cmp*(plantSort.direction==='asc'?1:-1)});
 if(selectedPlantName&&!rows.some(plant=>plant.name===selectedPlantName))selectedPlantName=null;
 const running=units.filter(plant=>plant.status==='running').length;
 $('#plant-count').textContent=`${rows.length} of ${units.length} generating units · ${running} with reported output · ${units.length-running} with no reported output`;
 $('#plant-rows').innerHTML=rows.map(plant=>{
  const selected=plant.name===selectedPlantName;
  const cells=plantColumns.map(([key])=>{const value=plantTableValue(plant,key),display=['installed','present','peak'].includes(key)?`${fmt(value,1)} MW`:esc(value??'—');return `<td class="${['installed','present','peak'].includes(key)?'num':''} ${key==='name'?'name':''}">${display}</td>`}).join('');
  return `<tr class="plant-row${selected?' active':''}" data-plant="${encodeURIComponent(plant.name)}" tabindex="0" role="button" aria-expanded="${selected}" aria-label="${selected?'Collapse':'Expand'} details for ${esc(plant.name)}">${cells}</tr>${selected?'<tr class="plant-expanded"><td colspan="7"><div class="plant-detail-shell"><div class="plant-detail" id="plant-detail" aria-live="polite"></div></div></td></tr>':''}`
 }).join('')||'<tr><td colspan="7" class="empty">No plants match these filters.</td></tr>';
 $('#plant-rows').querySelectorAll('[data-plant]').forEach(row=>{
  const toggle=()=>{const name=decodeURIComponent(row.dataset.plant);if(selectedPlantName===name){selectedPlantName=null;row.classList.remove('active');row.setAttribute('aria-expanded','false');$('#plant-rows').querySelector('.plant-expanded')?.classList.add('is-closing');window.setTimeout(()=>{if(!selectedPlantName)updatePlants()},190);return}selectedPlantName=name;updatePlants()};
  row.addEventListener('click',toggle);row.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();toggle()}});
 });
 document.querySelectorAll('.plant-table [data-filter]').forEach(input=>{input.oninput=()=>{plantFilters[input.dataset.filter]=input.value;updatePlants()}});
 $('#plant-status-filter').querySelectorAll('[data-status]').forEach(button=>{button.onclick=()=>{plantStatusFilter=button.dataset.status;$('#plant-status-filter').querySelectorAll('[data-status]').forEach(item=>{const active=item===button;item.classList.toggle('active',active);item.setAttribute('aria-pressed',String(active))});updatePlants()}});
 document.querySelectorAll('.plant-sort').forEach(button=>{button.querySelector('span').textContent=plantSort.key===button.dataset.sort?(plantSort.direction==='asc'?'↑':'↓'):'↕';button.onclick=()=>{const key=button.dataset.sort;plantSort=plantSort.key===key?{key,direction:plantSort.direction==='asc'?'desc':'asc'}:{key,direction:['installed','present','peak'].includes(key)?'desc':'asc'};updatePlants()}});
 currentPlantMap?.update(rows);
 if(selectedPlantName)showPlantDetail(selectedPlantName);
}
function plantWaterOverlay(name,report){
 if(!/^Karnaphuli\s+Hydro\s+PP(?:\s+Unit\b|$)/i.test(String(name).trim()))return null;
 const water=report.water_level;
 const legacy=(report.plant_units||[]).find(unit=>unit.name?.trim().toLowerCase()==='water level');
 const points=(water?.hourly||legacy?.hourly||[]).map(row=>({time:row.time,value:water?row.level_ft_msl:row.mw}));
 const byTime=new Map(points.filter(row=>Number.isFinite(row.value)&&row.value>=0).map(row=>[row.time,row.value]));
 return {byTime,source:water?.source_range||'GenLog · Water Level'};
}
function showPlantDetail(name){
 const plant=plantUnits().find(item=>item.name===name);if(!plant)return;
 selectedPlantName=name;
 const status=plant.status==='running'?'Generating':'No output reported';
 const rows=(plant.hourly||[]).map(point=>({time:point.time,output_selected:point.mw}));
 const series=[{key:'output_selected',name:`Selected report · ${shortDate(data.date)}`,color:'#147d58'}];
 for(const [day,report,,color] of comparisonSources()){
  if(!report)continue;
  const match=(report.plant_units||[]).find(unit=>normalizedPlantName(unit.name)===normalizedPlantName(name));
  if(!match?.hourly?.length)continue;
  const key=`output_${day}`,byTime=new Map(match.hourly.map(point=>[point.time,point.mw]));
  rows.forEach(row=>{row[key]=byTime.get(row.time)??null});
  series.push({key,name:`${dayLabel(day)} · ${shortDate(report.date)}`,color,dashArray:comparisonStyle(day).dash});
 }
 const water=plantWaterOverlay(name,data);
 if(water){
  rows.forEach(row=>{row.water_level_ft_msl=water.byTime.get(row.time)??null});
  series.push({key:'water_level_ft_msl',name:'Kaptai Lake water level',color:'#087e8b',axis:'right',unit:'ft MSL',dashArray:'6 4'});
 }
 const waterNote=water?`<p class="note plant-water-note">Kaptai Lake water level · ${esc(shortDate(data.date))} · ${esc(water.source)} · ${rows.filter(row=>Number.isFinite(row.water_level_ft_msl)&&row.time.endsWith(':00')).length}/24 hourly readings. Water level uses the independent right axis in feet above mean sea level (ft MSL). Missing readings remain gaps. Toggle the water-level layer in the legend.</p>`:'';
 const curve=rows.length?chart(rows,series,{key:'plants:'+normalizedPlantName(name)}):'<p class="plant-detail-empty">Hourly GenLog readings are unavailable for this report.</p>';
 const p2=matchPlant(data.plants,name),forecast=matchPlant(data.forecast?.plants,name);
 const present=plant.present_capacity_mw??p2?.present_capacity_mw??p2?.capacity_mw;
 const reportedInstalled=plant.installed_capacity_mw??p2?.installed_capacity_mw??forecast?.capacity_mw;
 const hasInstalled=Number.isFinite(Number(reportedInstalled))&&Number(reportedInstalled)>0;
 const installed=hasInstalled?Number(reportedInstalled):(Number.isFinite(Number(present))&&Number(present)>0?Number(present):null);
 const installedFallback=!hasInstalled&&installed!=null;
 const hourlyValues=(plant.hourly||[]).filter(point=>typeof point.mw==='number');
 const peak=plant.peak_generation_mw??plant.peak_mw??(hourlyValues.length?Math.max(...hourlyValues.map(point=>point.mw)):null);
 const energy=plant.energy_mwh??p2?.energy_mwh;
 const operatingHours=plant.operating_hours??hourlyValues.filter(point=>point.time.endsWith(':00')&&point.mw>0).length;
 const capacityFactor=installed>0&&energy!=null?energy/(installed*24)*100:null;
 const puf=installed>0&&energy!=null&&operatingHours>0?energy/(installed*operatingHours)*100:null;
 const utilizationRatio=installed>0&&peak!=null?peak/installed*100:null;
 const fuel=plant.fuel??forecast?.fuel??'—',producer=plant.producer??forecast?.producer??p2?.producer??'—';
 const math=(latex,body)=>`<math class="plant-formula" display="block" alttext="${esc(latex)}" aria-label="${esc(latex)}" data-latex="${esc(latex)}"><mrow>${body}</mrow></math>`;
 const cfFormula=math(String.raw`\frac{Actual Energy Generated}{Installed Capacity × Total Hours (24)} × 100%`,`<mfrac><mtext>Actual Energy Generated</mtext><mrow><mo>(</mo><mtext>Installed Capacity</mtext><mo>×</mo><mtext>Total Hours (24)</mtext><mo>)</mo></mrow></mfrac><mo>×</mo><mtext>100%</mtext>`);
 const pufFormula=math(String.raw`\frac{Energy Produced}{Installed Capacity × Actual Operating Hours} × 100%`,`<mfrac><mtext>Energy Produced</mtext><mrow><mo>(</mo><mtext>Installed Capacity</mtext><mo>×</mo><mtext>Actual Operating Hours</mtext><mo>)</mo></mrow></mfrac><mo>×</mo><mtext>100%</mtext>`);
 const ratioFormula=math(String.raw`\frac{Maximum Plant Output (MW)}{Installed Capacity (MW)} × 100%`,`<mfrac><mtext>Maximum Plant Output (MW)</mtext><mtext>Installed Capacity (MW)</mtext></mfrac><mo>×</mo><mtext>100%</mtext>`);
 const reading=(title,value,unit,description,note='',formulaMarkup='')=>`<div><span class="plant-metric-title" tabindex="0" aria-label="${esc(title)}">${esc(title)}<span class="plant-tooltip" role="tooltip"><span class="plant-tooltip-description">${esc(description)}${note?` ${esc(note)}`:''}</span>${formulaMarkup}</span></span><strong>${value}${unit?` ${unit}`:''}</strong>${note&&title==='Installed Capacity'?`<small>${esc(note)}</small>`:''}</div>`;
 const installedSource=installedFallback?'P2 · Present Capacity (Installed Capacity unavailable)':'P2 · Installed Capacity';
 const sources=`<details class="more-information plant-more-information"><summary>More information</summary><div class="plant-source-note"><h4>DATA SOURCES</h4><ul><li><strong>Installed Capacity:</strong> ${installedSource}; fallback value is also shown as Present capacity</li><li><strong>Present capacity:</strong> P2 · Present Capacity</li><li><strong>Peak Generation today, Energy generated today, operating hours:</strong> GenLog · hourly readings, Total KWH</li><li><strong>Capacity Factor / Utilization:</strong> calculated from GenLog · Total KWH and P2 · Installed Capacity (or Present Capacity fallback)</li><li><strong>Plant Utilization Factor (PUF):</strong> calculated from GenLog · Total KWH, hourly readings and P2 · Installed Capacity (or Present Capacity fallback)</li><li><strong>Utilization ratio:</strong> calculated from GenLog · maximum hourly reading and P2 · Installed Capacity (or Present Capacity fallback)</li><li><strong>Fuel, Producer:</strong> Forecast · Fuel, Producer</li></ul></div></details>`;
 $('#plant-detail').innerHTML=`<div class="plant-detail-heading"><div><h3>${esc(name)}</h3><span class="plant-status ${plant.status==='running'?'is-running':''}">${status}</span></div><span class="tag">GENLOG · ${water?'MW + FT MSL':'MW'} / BST</span></div><p class="plant-metric-date">Metrics for operating day ${esc(shortDate(data.date))}</p><div class="plant-metrics">${reading('Installed Capacity',fmt(installed,1),'MW','Maximum rated output of the plant’s installed equipment.',installedFallback?'Data unavailable, using present capacity value.':'')}${reading('Present capacity',fmt(present,1),'MW','Output capacity currently available from the plant.')}${reading('Peak Generation today',fmt(peak,1),'MW','Highest output recorded at any reading time today.')}${reading('Capacity Factor / Utilization',fmt(capacityFactor,1),'%','Actual energy generated compared with the energy the plant could generate at installed capacity continuously for 24 hours.','',cfFormula)}${reading('Plant Utilization Factor (PUF)',fmt(puf,1),'%','Energy produced compared with installed capacity during the hours when the plant was operating.',`Actual operating hours: ${operatingHours}; the number of hourly readings when the plant was not at zero.`,pufFormula)}${reading('Utilization ratio',fmt(utilizationRatio,1),'%','Peak output recorded for this plant compared with its installed capacity.','',ratioFormula)}${reading('Energy generated today',fmt(energy,1),'MWh','Total electrical energy produced over the operating day.')}${reading('Fuel',esc(fuel),'','Fuel type recorded for the plant.')}${reading('Producer',esc(producer),'','Company or agency listed as the plant producer.')}</div><div class="plant-output-chart">${curve}${waterNote}</div>${sources}`;
 setupCharts('plants');
 const scroller=document.querySelector('.plant-table-wrap'),detail=$('#plant-detail');
 if(scroller&&detail){
  const header=scroller.querySelector('thead').getBoundingClientRect().height;
  const fit=()=>scroller.style.setProperty('--plant-expanded-height',Math.ceil(detail.scrollHeight+header+100)+'px');
  fit();plantDetailObserver?.disconnect();
  if(window.ResizeObserver){plantDetailObserver=new window.ResizeObserver(fit);plantDetailObserver.observe(detail);}
  scroller.scrollLeft=0;
  const expanded=detail.closest('.plant-expanded');
  scroller.scrollTop+=expanded.getBoundingClientRect().top-scroller.getBoundingClientRect().top-header-2;
 }
}

function regionalFuelBarChart(fuel){
 const rows=(data.regions||[]).map(region=>({name:region.name,value:(Number(region.fuels?.[fuel])||0)/1000})).sort((a,b)=>b.value-a.value||a.name.localeCompare(b.name));
 const W=900,H=360,L=62,R=18,T=22,B=80,plotHeight=H-T-B,plotWidth=W-L-R,maxValue=Math.max(0,...rows.map(row=>row.value)),maxY=maxValue>0?Math.ceil(maxValue/5)*5:5,slot=plotWidth/Math.max(1,rows.length),barWidth=Math.min(52,slot*.62),color=colors[fuel]||'#69d5bc';
 const y=value=>H-B-(value/maxY)*plotHeight;let body='';
 for(let tick=0;tick<=4;tick++){const value=maxY*tick/4,position=y(value);body+='<line class="axis" x1="'+L+'" x2="'+(W-R)+'" y1="'+position+'" y2="'+position+'"/><text x="'+(L-8)+'" y="'+(position+4)+'" text-anchor="end">'+fmt(value,2)+'</text>'}
 rows.forEach((row,index)=>{const center=L+slot*(index+.5),top=y(row.value),barHeight=Math.max(0,H-B-top),x=center-barWidth/2;body+='<rect x="'+x+'" y="'+top+'" width="'+barWidth+'" height="'+barHeight+'" fill="'+color+'"><title>'+esc(row.name)+': '+fmt(row.value,2)+' MKWHr</title></rect><text x="'+center+'" y="'+Math.max(T-4,top-7)+'" text-anchor="middle">'+fmt(row.value,2)+'</text><text x="'+center+'" y="'+(H-B+22+(index%2)*24)+'" class="regional-axis-label" text-anchor="middle">'+esc(row.name)+'</text>'});
 return '<div class="regional-fuel-chart-scroll" tabindex="0" aria-label="Scroll regional fuel chart"><svg class="chart regional-fuel-svg" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="'+esc(fuel+' generation by region in MKWHr, ranked from highest to lowest')+'">'+body+'</svg></div>'
}
function regionalSnapshotChart(){
 const reports=[{key:'selected',label:'Selected day · '+shortDate(data.date),report:data,dateColor:'var(--ink)'},...comparisonSources().map(([day,report])=>({key:day,label:dayLabel(day)+' · '+shortDate(report.date),report,dateColor:comparisonStyle(day).color,dash:comparisonStyle(day).dash}))];
 const patternPrefix='regional-dates-'+(++chartId);
 const patternDef=(id,index)=>{const size=6+Math.floor((index-1)/4)*2,kind=(index-1)%4;
  const marks=kind===0?'<path d="M-2 2L2 -2M0 '+size+'L'+size+' 0M'+(size-2)+' '+(size+2)+'L'+(size+2)+' '+(size-2)+'"/>':kind===1?'<path d="M0 0L'+size+' '+size+'M-2 '+(size-2)+'L2 '+(size+2)+'M'+(size-2)+' -2L'+(size+2)+' 2"/>':kind===2?'<path d="M0 0L'+size+' '+size+'M0 '+size+'L'+size+' 0"/>':'<circle cx="3" cy="3" r="1.3" fill="#172d35" stroke="none"/>';
  return '<pattern id="'+id+'" width="'+size+'" height="'+size+'" patternUnits="userSpaceOnUse"><g stroke="#172d35" stroke-width="1.2" opacity=".65">'+marks+'</g></pattern>';
 };
 const series=[{key:'generation_mw',name:'Daily generation',color:'#4e79a7'},{key:'demand_mw',name:'Evening demand',color:'#f28e2b'},{key:'shed_mw',name:'Reported load shedding',color:'#e15759'}];
 const pointAttrs=(row,source,item,value)=>' class="regional-snapshot-point" tabindex="0" role="img" data-region="'+esc(row.name)+'" data-report="'+esc(source.label)+'" data-metric="'+item.key+'" data-label="'+esc(item.name)+'" data-value="'+esc(fmt(value,2))+'" data-values="'+esc(JSON.stringify(row.values[reports.indexOf(source)]))+'" aria-label="'+esc(row.name+' · '+source.label+' · '+item.name+': '+fmt(value,2)+' MW')+'"';
 const rows=(data.regions||[]).map(region=>({name:region.name,values:reports.map(source=>{const match=(source.report.regions||[]).find(item=>item.name===region.name);return match?{generation_mw:Number.isFinite(match.energy_mwh)?match.energy_mwh/24:null,demand_mw:Number.isFinite(match.demand_mw)?match.demand_mw:null,shed_mw:Number.isFinite(match.shed_mw)?match.shed_mw:null}:null})}));
 const W=900,H=378,L=68,R=20,T=24,B=84,plotWidth=W-L-R,plotHeight=H-T-B,slot=plotWidth/Math.max(rows.length,1),x=index=>L+slot*(index+.5);
 const maxValue=Math.max(0,...rows.map(row=>regionalSnapshotStyle==='stacked'?row.values.reduce((max,values)=>Math.max(max,values?series.reduce((sum,item)=>sum+(Number(values[item.key])||0),0):0),0):Math.max(0,...row.values.flatMap(values=>values?series.map(item=>values[item.key]).filter(Number.isFinite):[]))));
 const step=Math.max(100,Math.ceil(maxValue/4/100)*100),maxY=step*4,y=value=>H-B-(value/maxY)*plotHeight;
 let body='<defs>'+reports.slice(1).map((source,index)=>patternDef(patternPrefix+'-'+(index+1),index+1)).join('')+'</defs>';
 for(let tick=0;tick<=4;tick++){const value=step*tick,position=y(value);body+='<line class="axis" x1="'+L+'" x2="'+(W-R)+'" y1="'+position+'" y2="'+position+'"/><text x="'+(L-9)+'" y="'+(position+4)+'" text-anchor="end">'+fmt(value)+'</text>'}
 if(regionalSnapshotStyle==='stacked'){
  const pitch=slot*.84/reports.length,barWidth=Math.min(32,pitch*.68);
  rows.forEach((row,index)=>reports.forEach((source,reportIndex)=>{const values=row.values[reportIndex];if(!values)return;const center=x(index)+(reportIndex-(reports.length-1)/2)*pitch;let accumulated=0;for(const item of series){const value=values[item.key];if(!Number.isFinite(value))continue;const top=y(accumulated+value),bottom=y(accumulated),height=Math.max(0,bottom-top);body+='<rect'+pointAttrs(row,source,item,value)+' x="'+(center-barWidth/2)+'" y="'+top+'" width="'+barWidth+'" height="'+height+'" fill="'+item.color+'"></rect>';accumulated+=value}if(accumulated>0)body+='<rect class="regional-snapshot-date-outline" x="'+(center-barWidth/2)+'" y="'+y(accumulated)+'" width="'+barWidth+'" height="'+(y(0)-y(accumulated))+'" fill="'+(reportIndex?'url(#'+patternPrefix+'-'+reportIndex+')':'none')+'" pointer-events="none" stroke="'+source.dateColor+'" stroke-width="1.5"><title>'+esc(source.label)+'</title></rect>';body+='<text class="regional-date-number" x="'+center+'" y="'+(H-B+16)+'" text-anchor="middle" font-size="10" font-weight="600">'+(reportIndex+1)+'</text>'}));
 }else{
  reports.forEach((source,reportIndex)=>series.forEach(item=>{const points=rows.flatMap((row,index)=>Number.isFinite(row.values[reportIndex]?.[item.key])?[[index,row.values[reportIndex][item.key]]]:[]);const dash=source.dash||'none';body+='<polyline fill="none" stroke="'+item.color+'" stroke-width="'+(reportIndex===0?'2.5':'1.8')+'" stroke-dasharray="'+dash+'" points="'+points.map(([index,value])=>x(index)+','+y(value)).join(' ')+'"/>';points.forEach(([index,value])=>{body+='<circle'+pointAttrs(rows[index],source,item,value)+' cx="'+x(index)+'" cy="'+y(value)+'" r="'+(reportIndex===0?'3.5':'2.8')+'" fill="'+item.color+'" stroke="'+source.dateColor+'" stroke-width="1.5"></circle>'})}));
 }
 rows.forEach((row,index)=>{body+='<text x="'+x(index)+'" y="'+(H-B+(regionalSnapshotStyle==='stacked'?38:24)+(index%2)*24)+'" class="regional-axis-label" text-anchor="middle">'+esc(row.name)+'</text>'});
 const metricLegend=series.map(item=>'<span class="regional-snapshot-key">'+legendSwatch({...item,bar:regionalSnapshotStyle==='stacked'})+esc(item.name)+'</span>').join('');
 const dateLegend=reports.map((source,index)=>'<span class="regional-snapshot-date-key" title="'+esc(source.label)+'">'+(regionalSnapshotStyle==='stacked'?'<svg class="legend-swatch" viewBox="0 0 44 14" aria-hidden="true"><defs>'+(index?patternDef(patternPrefix+'-legend-'+index,index):'')+'</defs><rect x="1" y="1" width="42" height="12" fill="#aebfca"/><rect x="1" y="1" width="42" height="12" fill="'+(index?'url(#'+patternPrefix+'-legend-'+index+')':'none')+'" stroke="'+source.dateColor+'"/></svg>':legendSwatch({name:source.label,color:source.dateColor,noMarkers:true,dashArray:source.dash||'none'}))+'<span class="regional-date-caption"><strong>'+(index+1)+' · '+esc(shortDate(source.report.date))+'</strong><small>'+esc(source.key==='selected'?'Selected day':source.key.startsWith('custom_')?'Comparison':dayLabel(source.key))+'</small></span></span>').join('');
 return '<div class="regional-snapshot-chart-wrap"><div class="regional-snapshot-controls"><label>Chart style <select data-regional-snapshot-style aria-label="Regional data chart style"><option value="line" '+(regionalSnapshotStyle==='line'?'selected':'')+'>Line chart</option><option value="stacked" '+(regionalSnapshotStyle==='stacked'?'selected':'')+'>Stacked bar</option></select></label></div><div class="regional-snapshot-chart-scroll"><svg class="regional-snapshot-chart" viewBox="0 0 '+W+' '+H+'" role="group" aria-label="Regional daily generation, evening demand, and reported load shedding in megawatts for selected and comparison dates"><title>Regional daily generation, evening demand, and reported load shedding in megawatts for selected and comparison dates</title>'+body+'</svg></div><div class="chart-tooltip regional-snapshot-tooltip" role="status" hidden></div><div class="regional-snapshot-legend" aria-label="Chart series"><div class="regional-metric-keys" aria-label="Measures">'+metricLegend+'</div><div class="regional-date-keys" aria-label="Operating dates">'+dateLegend+'</div></div><p class="note">Daily generation is shown as 24-hour average MW (regional daily energy divided by 24); evening demand and load shedding are P1 snapshots at the reported evening peak'+(data.regional_snapshot?.time?' ('+esc(data.regional_snapshot.time)+' BST)':'')+'. Comparison reports use the matching region and operating date. Metric colors identify measures; full-bar patterns and numbered date labels distinguish operating dates in stacked bars; line patterns distinguish dates in line charts.</p></div>';
}
const gridAreaInformation = `<details class="more-information">
  <summary>More information</summary>
  <div>
    <h3>Entire Eastern Grid</h3>
    <ul><li>Dhaka area</li><li>Chattogram area</li><li>Cumilla area</li><li>Mymensingh area</li><li>Sylhet area</li></ul>
    <h3>Entire Western Grid</h3>
    <ul><li>Khulna area</li><li>Barishal area</li><li>Rajshahi area</li><li>Rangpur area</li></ul>
  </div>
</details>`;

function regions(){
 const palette={Rangpur:'#a87930',Rajshahi:'#86e89a',Mymensingh:'#dbe97c',Sylhet:'#d3ad59',Dhaka:'#16c6d7',Cumilla:'#2225d0',Khulna:'#2018a8',Barishal:'#a77a31',Chattogram:'#1599e7'};
 const mapPanel=`<section class="panel full region-map-panel"><div class="panel-head"><div><h2>Operating regions</h2><p>Explore the nine power-planning areas · hover, focus or tap a region for its daily readings</p></div></div><div class="region-map-layout"><div class="geomap-viewport"><div class="region-map-frame" id="region-map-frame" aria-label="Interactive map of Bangladesh operating regions"><div class="region-map-loading" role="status">Loading regional boundaries…</div></div><div class="map-controls" aria-label="Map controls"><button type="button" data-map-zoom="in" aria-label="Zoom in">+</button><button type="button" data-map-zoom="out" aria-label="Zoom out">−</button><button type="button" data-map-reset>Reset</button></div></div><aside class="region-map-detail" id="region-map-detail" aria-live="polite"><span class="region-map-kicker">EXPLORE A REGION</span><h3>Bangladesh</h3><p>Hover, focus or tap a colored region or its name to see the selected day’s operating snapshot.</p></aside></div><div class="region-map-key" aria-label="Operating regions">${data.regions.map(region=>`<button type="button" class="region-key-item" data-map-select="${esc(region.name)}"><i style="--region-color:${palette[region.name]||'#7b8d83'}"></i>${esc(region.name)}</button>`).join('')}</div><p class="note">Nine operating regions based on the local planning map. Drag to pan; use the wheel or buttons to zoom.</p>${gridAreaInformation}</section>`;
 const sources=comparisonSources(),reports=[['Selected day',data],...sources.map(([day,report])=>[day,report])];
 const maxEnergy=Math.max(...reports.flatMap(([,report])=>report.regions.map(region=>region.energy_mwh)));
 const cards=data.regions.map(region=>{
  const bars=sources.map(([day,report])=>{
   const match=report.regions.find(item=>item.name===region.name),energy=match?.energy_mwh||0,color=comparisonStyle(day).color;
   return `<div class="region-compare-row"><div class="region-compare-head"><span>${dayLabel(day)}</span><strong>${fmt(energy/1000,2)} GWh</strong></div><div class="track"><div class="fill" style="background:${color};width:${energy/maxEnergy*100}%"></div></div></div>`;
  }).join('');
  return `<section class="panel region-card"><div class="panel-head"><h3>${esc(region.name)}</h3><span class="tag">${fmt(region.energy_mwh/data.summary.energy_mwh*100,1)}% of energy</span></div><div class="label">Daily generation · includes assigned imports</div><div class="value">${fmt(region.energy_mwh/1000,2)}<span>GWh</span></div><div class="track"><div class="fill" style="background:var(--green);width:${region.energy_mwh/maxEnergy*100}%"></div></div>${bars?`<div class="region-compare">${bars}</div>`:''}<div class="mini"><span>Evening demand</span><strong>${fmt(region.demand_mw)} MW</strong></div><div class="mini"><span>Reported load shedding</span><strong>${fmt(region.shed_mw)} MW</strong></div></section>`;
 }).join('');
 const fuelHead=Object.keys(data.fuels).map(fuel=>`<th class="num">${fuel}</th>`).join('');
 const fuelRows=data.regions.map(region=>`<tr><td class="name">${esc(region.name)}</td>${Object.values(region.fuels).map(value=>`<td class="num">${fmt(value/1000,2)}</td>`).join('')}</tr>`).join('');
 const fuelTable=`<div class="table-wrap"><table class="regional-fuel-table"><thead><tr><th>Region</th>${fuelHead}</tr></thead><tbody>${fuelRows}</tbody></table></div><p class="note">Demand and load shedding are regional evening-peak snapshots at 21:00, as reported in the P1 sheet. Do not compare their sum directly with generation-side national demand.</p>`;
 const fuelTypes=Object.keys(data.fuels||{});
 if(!selectedRegionalFuel||!fuelTypes.includes(selectedRegionalFuel))selectedRegionalFuel=fuelTypes[0]||null;
 const fuelOptions=fuelTypes.map(fuel=>'<button type="button" class="regional-fuel-option" data-regional-fuel="'+esc(fuel)+'" aria-pressed="'+(fuel===selectedRegionalFuel)+'" style="--fuel-color:'+esc(colors[fuel]||'#a0b1b6')+'">'+legendSwatch({name:fuel,color:colors[fuel]||'#a0b1b6',bar:true})+esc(fuel)+'</button>').join('');
 const fuelExplorer=fuelTypes.length?'<div class="regional-fuel-explorer"><div class="regional-fuel-options" role="group" aria-label="Choose a fuel type">'+fuelOptions+'</div><div class="regional-fuel-visual"><p data-regional-fuel-selected>'+esc(selectedRegionalFuel)+' · generation by region, highest to lowest</p><div data-regional-fuel-chart>'+regionalFuelBarChart(selectedRegionalFuel)+'</div></div></div>':'<p class="empty">No regional fuel data is available.</p>';
 return `${mapPanel}${panel('Regional generation, demand & load shedding','Regional daily generation and 21:00 evening snapshots',regionalSnapshotChart())}<div class="region-grid">${cards}</div>${panel('Regional fuel mix','Published daily energy by operating region',fuelTable,'GWh')}${panel('Regional generation by fuel type','Select a fuel type to compare daily generation across regions',fuelExplorer,'MKWHr')}`;
}
async function setupRegionMap(){
 const frame=$('#region-map-frame');if(!frame)return;
 try{
  const response=await fetch('planning-regions.svg');if(!response.ok)throw Error('Regional boundaries could not be loaded');
  const markup=await response.text();if(!frame.isConnected)return;frame.innerHTML=markup;
  const svg=frame.querySelector('svg'),group=svg?.querySelector('.planning-regions');if(!svg||!group)throw Error('Regional map is unavailable');
  const bounds=group.getBBox(),padding=100;
  const home={x:bounds.x-padding,y:bounds.y-padding,w:bounds.width+padding*2,h:bounds.height+padding*2};
  let view={...home},drag=null,suppressClick=false;
  svg.setAttribute('preserveAspectRatio','xMidYMid meet');
  const detail=$('#region-map-detail'),defaultDetail=detail.innerHTML;
  const clear=()=>{
   frame.querySelectorAll('.planning-region').forEach(path=>{path.classList.remove('is-selected','is-muted');path.setAttribute('aria-pressed','false')});
   document.querySelectorAll('[data-map-select]').forEach(button=>{button.classList.remove('is-active');button.setAttribute('aria-pressed','false')});
   detail.innerHTML=defaultDetail;
  };
  const applyView=()=>svg.setAttribute('viewBox',`${view.x} ${view.y} ${view.w} ${view.h}`);
  applyView();
  const select=name=>{
   const region=data.regions.find(item=>item.name===name);if(!region)return;
   const slug=name.toLowerCase().replace(/[^a-z0-9]/g,'');
   frame.querySelectorAll('.planning-region').forEach(path=>{path.classList.toggle('is-selected',path.dataset.region===slug);path.classList.toggle('is-muted',path.dataset.region!==slug);path.setAttribute('aria-pressed',String(path.dataset.region===slug))});
   document.querySelectorAll('[data-map-select]').forEach(button=>{button.classList.toggle('is-active',button.dataset.mapSelect===name);button.setAttribute('aria-pressed',String(button.dataset.mapSelect===name))});
   const color=({Rangpur:'#a87930',Rajshahi:'#86e89a',Mymensingh:'#dbe97c',Sylhet:'#d3ad59',Dhaka:'#16c6d7',Cumilla:'#2225d0',Khulna:'#2018a8',Barishal:'#a77a31',Chattogram:'#1599e7'})[name]||'#147d58';
   $('#region-map-detail').innerHTML=`<span class="region-map-kicker">OPERATING REGION</span><h3><i style="--region-color:${color}"></i>${esc(region.name)}</h3><div class="region-map-reading"><span>Daily generation · includes assigned imports</span><strong>${fmt(region.energy_mwh/1000,2)} <small>GWh</small></strong></div><div class="region-map-reading"><span>Evening demand</span><strong>${fmt(region.demand_mw)} <small>MW</small></strong></div><div class="region-map-reading"><span>Reported load shedding</span><strong>${fmt(region.shed_mw)} <small>MW</small></strong></div>`;
  };
  const constrain=(value,size,axis)=>Math.max(home[axis],Math.min(home[axis]+home[size]-view[size],value));
  const mapPoint=event=>new DOMPoint(event.clientX,event.clientY).matrixTransform(svg.getScreenCTM().inverse());
  const zoom=(factor,anchor={x:view.x+view.w/2,y:view.y+view.h/2})=>{const w=Math.max(900,Math.min(home.w,view.w*factor)),h=w*home.h/home.w;view={x:anchor.x-(anchor.x-view.x)*w/view.w,y:anchor.y-(anchor.y-view.y)*h/view.h,w,h};view.x=constrain(view.x,'w','x');view.y=constrain(view.y,'h','y');applyView()};
  frame.querySelectorAll('.planning-region').forEach(path=>{const show=()=>{const region=data.regions.find(item=>item.name.toLowerCase().replace(/[^a-z0-9]/g,'')===path.dataset.region);if(region)select(region.name)};path.addEventListener('pointerenter',show);path.addEventListener('pointerleave',clear);path.addEventListener('blur',clear);path.addEventListener('focus',show);path.addEventListener('click',show);path.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();path.dispatchEvent(new Event('click'))}});path.setAttribute('tabindex','0');path.setAttribute('role','button');path.setAttribute('aria-pressed','false')});
  document.querySelectorAll('[data-map-select]').forEach(button=>{const show=()=>select(button.dataset.mapSelect);button.addEventListener('pointerenter',show);button.addEventListener('pointerleave',clear);button.addEventListener('blur',clear);button.addEventListener('focus',show);button.addEventListener('click',show)});
  document.querySelector('[data-map-zoom="in"]').addEventListener('click',()=>zoom(.72));document.querySelector('[data-map-zoom="out"]').addEventListener('click',()=>zoom(1.38));document.querySelector('[data-map-reset]').addEventListener('click',()=>{view={...home};applyView();clear()});
  svg.addEventListener('wheel',event=>{event.preventDefault();zoom(event.deltaY<0?.82:1.22,mapPoint(event))},{passive:false});
  svg.addEventListener('pointerleave',clear);
  svg.addEventListener('click',event=>{if(!event.target.closest('.planning-region'))clear()});
  frame.addEventListener('keydown',event=>{if(event.key==='Escape')clear()});
  svg.addEventListener('pointerdown',event=>{drag={x:event.clientX,y:event.clientY,viewX:view.x,viewY:view.y,moved:false};});svg.addEventListener('pointermove',event=>{if(!drag)return;const dx=event.clientX-drag.x,dy=event.clientY-drag.y;if(Math.abs(dx)+Math.abs(dy)>4){drag.moved=true;svg.setPointerCapture(event.pointerId)}const matrix=svg.getScreenCTM();view.x=constrain(drag.viewX-dx/matrix.a,'w','x');view.y=constrain(drag.viewY-dy/matrix.d,'h','y');applyView()});svg.addEventListener('click',event=>{if(suppressClick){event.preventDefault();event.stopImmediatePropagation();suppressClick=false}},true);['pointerup','pointercancel'].forEach(type=>svg.addEventListener(type,()=>{if(drag?.moved)suppressClick=true;drag=null}));
 }catch(error){frame.innerHTML='<p class="region-map-error">Regional boundaries could not be loaded. The regional figures below are still available.</p>';console.error(error)}
}
const importHistory=new Map();
const importAverageSeries={key:'historical_average_mw',name:'Historical average · prior 14 days',color:'#805ca8',dashArray:'6 4',noMarkers:true};
const importRouteKey=name=>name.toLowerCase().includes('nepal')?'nepal':name.toLowerCase().match(/bheramara|tripura|adani|hvdc/)?.[0];
const importRouteNames={tripura:'Tripura - Cumilla',bheramara:'Bheramara HVDC',nepal:'Nepal HVDC',adani:'Adani Power'};
function importRouteName(name){
 const key=importRouteKey(name);
 return importRouteNames[key==='hvdc'?'bheramara':key]||name;
}
function importMatch(report,name){
 const routes=report.imports||[],key=importRouteKey(name);
 return routes.find(route=>route.name===name)|| (key?routes.find(route=>importRouteKey(route.name)===key):null);
}
function loadImportHistory(day){
 const entry={reports:null};
 importHistory.set(day,entry);
 const start=Date.parse(day+'T00:00:00Z');
 const dates=Array.from({length:14},(_,i)=>new Date(start-(i+1)*86400000).toISOString().slice(0,10));
 const index=window.BEGD_STATIC_DATA?.reports_by_operating_date;
 const candidates=index?dates.filter(date=>index[date]):dates;
 return (async()=>{
  const reports=[];
  for(let i=0;i<candidates.length;i+=4){
   const batch=await Promise.all(candidates.slice(i,i+4).map(async date=>{
    try{
     const response=await fetch('/api/report?date='+encodeURIComponent(date));
     if(response.ok){const report=await response.json();if(report.date===date&&report.imports?.length)return report;}
    }catch{}
    return null;
   }));
   reports.push(...batch.filter(Boolean));
  }
  entry.reports=reports;
 })();
}
function importAverage(reports,names){
 const samples={};
 if(!names.length)return samples;
 for(const report of reports){
  const routes=names.map(name=>new Map((importMatch(report,name)?.hourly||[]).map(row=>[row.time,row.mw])));
  for(const time of routes[0].keys()){
   const values=routes.map(route=>route.get(time));
   if(values.every(Number.isFinite))(samples[time]??=[]).push(values.reduce((a,b)=>a+b,0));
  }
 }
 return Object.fromEntries(Object.entries(samples).map(([time,values])=>[time,values.reduce((a,b)=>a+b,0)/values.length]));
}
const importPoints={
 baharampur:['Baharampur 400 kV, India',24.198539,88.1295562],
 bheramara:['Bheramara HVDC, Bangladesh',24.06772,89.00109,305864384],
 comilla:['Comilla South, Bangladesh',23.42879,91.16969,211045545],
 godda:['Godda Thermal Power Station, India',24.81176,87.14141,1006309265],
 dhalkebar:['Dhalkebar, Nepal',26.94323,85.95130,342370161]
};
const importConnections={
 bheramara:{points:[importPoints.baharampur,importPoints.bheramara],source:'https://www.adb.org/projects/44192-013/main'},
 tripura:{points:[['Surajmaninagar (TPTL), India',23.7532782,91.3030487],importPoints.comilla],source:'https://www.pib.gov.in/PressReleasePage.aspx?PRID=2248339&lang=2&reg=48'},
 adani:{points:[importPoints.godda,['Monakasha border, Bangladesh'],['Rahanpur 400 kV, Bangladesh',24.7850515,88.3321354,1301517779]],source:'https://erp.powergrid.gov.bd/web/projects/project_details/eyJpdiI6ImtiamZSUzFGakdnRXQyVjlLWGNuM2c9PSIsInZhbHVlIjoiSUlHcFE0a1k5SVM0VWsrYUZSRGhFQT09IiwibWFjIjoiM2EyNTkyZTViZmNiZDA0YjNhYWNkYTAxNjM1ZGQwMGJjMmQxYTNmY2ExMTMzZmFmNDg2YjY5NzA0ZmI1MTQyZSIsInRhZyI6IiJ9',note:'Dedicated 400 kV double-circuit line from the Godda switchyard to Rahanpur.'},
 nepal:{points:[importPoints.dhalkebar,['Muzaffarpur 400/220 kV, India',26.0670277,85.3672327],importPoints.baharampur,importPoints.bheramara],source:'https://www.isas.nus.edu.sg/papers/tripartite-pact-on-electricity-trade-climate-challenges-remain/',note:'NEA, BPDB and India’s NVVN signed the tripartite agreement on 3 October 2024 for 40 MW of seasonal imports, normally 15 June to 15 November. Power transits India’s grid and shares the Baharampur–Bheramara crossing.'}
};
function importRouteEndpoints(name){
 const key=importRouteKey(name);
 const route=importConnections[key==='hvdc'?'bheramara':key];
 if(!route)return '';
 const points=route.points.map(([label,lat,lon,way])=>{
  const coordinates=Number.isFinite(lat)&&Number.isFinite(lon);
  const url=way?'https://www.openstreetmap.org/way/'+way:coordinates
   ?`https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`
   :'https://www.openstreetmap.org/search?query='+encodeURIComponent(label);
  const location=coordinates?`${lat.toFixed(5)}° N, ${lon.toFixed(5)}° E`:'OSM search';
  return `${esc(label)} <a href="${url}" target="_blank" rel="noopener">(${location})</a>`;
 }).join(' → ');
 return `<p class="note import-endpoints">${points}. ${route.note||''} <a href="${route.source}" target="_blank" rel="noopener">Route source</a> · Map data © OpenStreetMap contributors.</p>`;
}
function importRoutesMap(report,history){
 const projection=window.BEGDPlantMap;
 if(!projection)return '';
 const colors={bheramara:'#166abb',tripura:'#087b58',adani:'#a23d14',nepal:'#793aa0'};
 const routes=Object.entries(importConnections).map(([key,connection])=>{
  const routeKey=key==='bheramara'?'Bheramara HVDC':key;
  const selected=importMatch(report,routeKey);
  const samples=(history||[]).flatMap(day=>(importMatch(day,routeKey)?.hourly||[]).map(row=>row.mw).filter(Number.isFinite));
  const points=connection.points.filter(([,lat,lon])=>Number.isFinite(lat)&&Number.isFinite(lon));

  return {key,color:colors[key],name:importRouteNames[key],
   energy:selected?.energy_mwh,from:connection.points[0][0],to:connection.points.at(-1)[0],points,
   max:samples.length?Math.max(...samples):null,min:samples.length?Math.min(...samples):null};
 });
 const width=920,height=490;
 const projected=point=>projection.project([point[2],point[1]]);
 const coordinates=routes.flatMap(route=>route.points.map(projected));
 const xs=coordinates.map(point=>point[0]),ys=coordinates.map(point=>point[1]);
 const spanX=Math.max(...xs)-Math.min(...xs),spanY=Math.max(...ys)-Math.min(...ys);
 const scale=Math.min((width-110)/spanX,(height-110)/spanY);
 const view={x:(Math.min(...xs)+Math.max(...xs)-width/scale)/2,y:(Math.min(...ys)+Math.max(...ys)-height/scale)/2,w:width/scale,h:height/scale};
 const xy=point=>{const [x,y]=projected(point);return [(x-view.x)*scale,(y-view.y)*scale]};
 const tiles=projection.tileViewport(view,width,height).map(tile=>`<img alt="" draggable="false" style="left:${100*tile.left/width}%;top:${100*tile.top/height}%;width:${100*tile.size/width}%;height:${100*tile.size/height}%" src="https://tile.openstreetmap.org/${tile.z}/${tile.x}/${tile.y}.png">`).join('');
 const osm=window.BEGDImportPaths||{};
 const lines=routes.map(route=>{
  const stations=route.points.map(xy);
  const sections=osm[route.key]?.map(({points})=>({points:points.map(([lon,lat])=>xy(['',lat,lon]))}))
   ||[{points:stations,schematic:true}];
  if(route.key==='nepal'&&osm.nepal&&osm.bheramara){
   const shared=osm.bheramara[0].points.map(([lon,lat])=>xy(['',lat,lon]));
   sections.push({points:[sections[0].points.at(-1),shared[0]],schematic:true});
   sections.push({points:shared,shared:true});
  }
  const flow=Number.isFinite(route.energy)&&route.energy>0;
  const paths=sections.map(({points,schematic,shared})=>{
   const path='M'+points.map(point=>point.map(value=>value.toFixed(2)).join(',')).join(' L');
   const middle=Math.floor((points.length-1)/2),a=points[middle],b=points[middle+1];
   const angle=Math.atan2(b[1]-a[1],b[0]-a[0])*180/Math.PI;
   const dash=schematic?' stroke-dasharray="8 6"':shared?' stroke-dasharray="2 7"':flow?'':' stroke-dasharray="5 4"';
   return `<path d="${path}" class="import-map-halo${shared?' import-map-shared':''}" aria-hidden="true"/>
    <path d="${path}" class="import-map-line${shared?' import-map-shared':''}" stroke="${route.color}"${dash}/>
    <path d="${path}" class="import-map-hit${shared?' import-map-shared-hit':''}" aria-hidden="true"/>
    ${flow?`<g aria-hidden="true" pointer-events="none">
     <path class="ewic-flow-motion" d="${path}" fill="none" stroke="#fff" stroke-width="2" stroke-dasharray="3 15" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
     <path class="ewic-flow-arrow" transform="translate(${(a[0]+b[0])/2} ${(a[1]+b[1])/2}) rotate(${angle})" d="M-6,-5 L1,0 L-6,5" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
    </g>`:''}`;
  }).join('');
  return `<g data-import-map-route="${route.key}" aria-label="${esc(route.name)}" aria-pressed="false" role="button" tabindex="0">${paths}
   ${stations.map(([x,y])=>`<circle cx="${x}" cy="${y}" r="4" fill="${route.color}" stroke="white" pointer-events="none"/>`).join('')}</g>`;
 }).join('');
 const wayLinks=(key)=>osm[key]?.flatMap(section=>section.ways).map(id=>
  `<a href="https://www.openstreetmap.org/way/${id}" target="_blank" rel="noopener">Way ${id}</a>`).join(' · ');
 const cards=routes.map(route=>{
  const energy=Number.isFinite(route.energy)?`${fmt(route.energy,2)} MWh (${fmt(route.energy/1000,3)} GWh)`:'Unavailable';
  const historyText=Number.isFinite(route.max)?`${fmt(route.max,2)} MW max · ${fmt(route.min,2)} MW min`:history?'Unavailable':'Loading…';
  return `<div class="import-map-tooltip" data-import-map-card="${route.key}" hidden><strong>${esc(route.name)}</strong><div>From ${esc(route.from)}</div><div>To ${esc(route.to)}</div><div>Selected-day energy · ${energy}</div><div>Prior 14 days · ${historyText}</div></div>`;
 }).join('');
 return `<section class="panel full" aria-labelledby="import-map-title" data-import-map>
  <div class="panel-head"><div><h2 id="import-map-title">Cross-border import routes</h2><p>Selected operating day · ${esc(shortDate(report.date))} · Bangladesh time</p></div></div>
  <div class="import-map-stage"><div class="import-map-frame"><div class="import-map-tiles" aria-hidden="true">${tiles}</div>
  <svg viewBox="0 0 ${width} ${height}" role="group" aria-label="Four import connections on OpenStreetMap streets">${lines}</svg>
  <div class="import-map-credit"><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a></div></div><div class="import-map-tooltip-area" aria-live="polite">${cards}</div></div>
  <div class="import-map-legend">${routes.map(route=>`<button type="button" aria-pressed="false" data-import-map-route="${route.key}"><i style="background:${route.color}" aria-hidden="true"></i>${esc(route.name)}</button>`).join('')}</div>
  <details class="more-information"><summary>More information</summary>
   <p class="note">Arrows show import direction for routes with reported positive energy. Hover or focus for details. Select a legend item to dim the other routes. Click elsewhere to show them all.</p>
   ${Object.keys(osm).length?`<h3>OpenStreetMap transmission ways</h3>${routes.map(route=>`<p class="note"><strong>${esc(route.name)}</strong> · ${wayLinks(route.key)||'Unavailable'}${route.key==='nepal'?'. Nepal’s long-dashed segment represents transit through India’s grid between the mapped crossings. Purple dots mark its use of the shared Baharampur–Bheramara crossing.':''}</p>`).join('')}`:''}
  </details></section>`;
}
document.addEventListener('click',event=>{
 const map=document.querySelector('[data-import-map]');
 if(map&&!event.target.closest?.('[data-import-map] .import-map-legend button'))map.dispatchEvent(new Event('import-map-reset'));
});
function setupImportRoutesMap(){
 const map=document.querySelector('[data-import-map]');
 if(!map)return;
 let selected=null;
 const routes=[...map.querySelectorAll('[data-import-map-route]')];
 const cards=[...map.querySelectorAll('[data-import-map-card]')];
 const show=key=>{
  cards.forEach(card=>{card.hidden=card.dataset.importMapCard!==key});
  routes.forEach(route=>{
   const own=route.dataset.importMapRoute;
   route.classList.toggle('is-active',own===(selected||key));
   route.classList.toggle('is-dimmed',Boolean(selected&&own!==selected));
   route.setAttribute('aria-pressed',String(own===selected));
  });
 };
 const reset=()=>{selected=null;show(null)};
 map.addEventListener('import-map-reset',reset);
 for(const route of routes){
  const key=route.dataset.importMapRoute;
  const isLegend=route.tagName.toLowerCase()==='button';
  const select=()=>{selected=selected===key?null:key;show(selected)};
  route.addEventListener('pointerenter',()=>show(key));
  route.addEventListener('pointerleave',()=>show(selected));
  route.addEventListener('focus',()=>show(key));
  route.addEventListener('blur',()=>show(selected));
  if(isLegend)route.addEventListener('click',select);
  route.addEventListener('keydown',event=>{
   if(event.key==='Escape')reset();
   if(!isLegend&&(event.key==='Enter'||event.key===' ')){
    event.preventDefault();reset();show(key);
   }
  });
 }
}
function imports(){
 const s=data.summary,sources=comparisonSources();
 const history=importHistory.get(data.date);
 const requestedDate=data.date;
 if(!history)loadImportHistory(requestedDate).then(()=>{
  if(location.hash==='#imports'&&data.date===requestedDate)render();
 });
 const reports=[data,...sources.map(([,report])=>report)];
 const importTimes=[...new Set(reports.flatMap(report=>(report.imports||[]).flatMap(item=>(item.hourly||[]).map(row=>row.time))))].sort();
 const sumImportsAtTime=(report,time)=>{
  const values=(report.imports||[]).flatMap(item=>(item.hourly||[]).filter(row=>row.time===time).map(row=>row.mw)).filter(value=>typeof value==='number'&&Number.isFinite(value));
  return values.length?values.reduce((sum,value)=>sum+value,0):null;
 };
 const totalRows=importTimes.map(time=>({time,total_mw:sumImportsAtTime(data,time)}));
 const totalSeries=[{key:'total_mw',name:'Total imports · selected day',color:'#347baf'}];
 for(const [day,report,color] of sources){
  const key=`total_mw_${day}`;
  totalRows.forEach(row=>{row[key]=sumImportsAtTime(report,row.time)});
  totalSeries.push({key,name:`Total imports · ${dayLabel(day)}`,color,dashArray:comparisonStyle(day).dash});
 }
 const historicalReports=history?.reports||[];
 const routeNames=(data.imports||[]).map(route=>route.name);
 const averageNote=history?.reports
  ?`Historical average uses the same clock time in the previous 14 calendar days · ${history.reports.length} archived reports available · missing readings excluded.`
  :'Loading historical import readings…';
 const addAverage=(rows,series,values)=>{
  rows.forEach(row=>{row.historical_average_mw=values[row.time]??null});
  if(rows.some(row=>Number.isFinite(row.historical_average_mw)))series.push(importAverageSeries);
 };
 addAverage(totalRows,totalSeries,importAverage(historicalReports,routeNames));
 const totalPanel=`<section class="panel full"><div class="panel-head"><div><h2>Total imports</h2><p>Combined hourly imports across all reported routes. The historical average requires a reading from every selected-day route at that time.</p></div><span class="tag">MW</span></div>${chart(totalRows,totalSeries,{key:'imports:total_mw',preserveGaps:true})}</section>`;
 const graphs=(data.imports||[]).map(item=>{
  const rows=(item.hourly||[]).map(row=>({...row})),series=[{key:'mw',name:'Reported import · selected day',color:'#347baf'}];
  for(const [day,report,color] of sources){const match=importMatch(report,item.name),byTime=new Map((match?.hourly||[]).map(row=>[row.time,row]));const key=`mw_${day}`;rows.forEach(row=>row[key]=byTime.get(row.time)?.mw??null);series.push({key,name:`Reported import · ${dayLabel(day)}`,color,dashArray:comparisonStyle(day).dash})}
  addAverage(rows,series,importAverage(historicalReports,[item.name]));
  return panel(esc(importRouteName(item.name)),`${fmt(item.energy_mwh/1000,2)} GWh imported during the day`,chart(rows,series,{key:'imports:'+item.name,preserveGaps:true})+importRouteEndpoints(item.name))
 });
 return `<div class="metrics">${metric('Total imported energy',fmt(s.import_mwh/1000,2),'GWh','Included in national energy total')}${metric('Share of total energy',fmt(s.import_mwh/s.energy_mwh*100,1),'%','Imported / national reported energy')}${metric('Import routes',(data.imports||[]).length,'','Bheramara HVDC · Tripura - Cumilla · Adani Power · Nepal HVDC')}${metric('Domestic energy',fmt((s.energy_mwh-s.import_mwh)/1000,2),'GWh','National total less imports')}</div>${totalPanel}${importRoutesMap(data,history?.reports)}<div class="grid">${graphs.join('')}</div><p class="note">${averageNote} Route energy comes from GenLog’s published Total KWH row. Route curves, total imports, and the selected-day curves come from the chosen workbook.</p>`
}
function realtimeYesterdayDate(){
 const day=currentDayData?.today_date||currentDayData?.date;
 if(!day)return null;
 const date=new Date(day+'T00:00:00Z');date.setUTCDate(date.getUTCDate()-1);
 return date.toISOString().slice(0,10);
}
function realtimePlot(rows,series,previousRows=[],options={}){
 options={...options,date:options.date||currentDayData?.today_date||currentDayData?.date};
 if(!realtimeYesterday)return chart(rows,series,{...options,preserveGaps:true});
 const yesterday=realtimeYesterdayDate(),today=currentDayData?.today_date||currentDayData?.date;
 if(!yesterday)return chart(rows,series,options);
 const minutes=time=>parseInt(time)*60+parseInt(time.slice(3));
 const datedRows=[
  ...previousRows.map(row=>({...row,label:shortDate(yesterday)+' · '+row.time,minute:minutes(row.time)})),
  ...rows.map(row=>({...row,label:shortDate(today)+' · '+row.time,minute:1440+minutes(row.time)}))
 ].sort((a,b)=>a.minute-b.minute);
 const hasPreviousReadings=series.some(item=>previousRows.some(row=>Number.isFinite(row[item.key])));
 const timeline={date:yesterday,xKey:'minute',xMax:2820,xTicks:[{minute:0,label:shortDate(yesterday)},{minute:720,label:'12:00'},{minute:1440,label:shortDate(today)},{minute:2160,label:'12:00'},{minute:2820,label:'23:00'}]};
 return chart(datedRows,series,{...options,...timeline,preserveGaps:true,comparisonTimeline:true})+(!hasPreviousReadings?'<p class="note realtime-history-unavailable">Yesterday’s readings unavailable for this plot.</p>':'');
}
function realtimeImportRows(routes,names){
 const times=[...new Set(routes.flatMap(route=>(route.hourly||[]).map(row=>row.time)))].sort();
 return times.map(time=>{
  const values=names.map(name=>routes.find(route=>route.name===name)?.hourly?.find(row=>row.time===time)?.mw??null);
  const present=values.filter(Number.isFinite);
  const complete=['Bheramara HVDC','Tripura','Adani','Nepal'].every(name=>{const index=names.indexOf(name);return index>=0&&Number.isFinite(values[index]);});
  return {time,total_import_mw:complete?present.reduce((sum,value)=>sum+value,0):null,...Object.fromEntries(values.map((value,index)=>['import_'+index,value]))};
 });
}
function realtimeShares(generation,routes,importRows){
 const byTime=new Map(importRows.map(row=>[row.time,row]));
 const expectedRoutes=['Bheramara HVDC','Tripura','Adani','Nepal'];
 const valid=value=>Number.isFinite(value)&&value>=0;
 return generation.map(row=>{
  const total=valid(row.total_mw)&&row.total_mw>0?row.total_mw:null;
  const completeImports=expectedRoutes.every(name=>routes.find(route=>route.name===name)?.hourly?.some(point=>point.time===row.time&&valid(point.mw)));
  const imported=byTime.get(row.time)?.total_import_mw,renewable=[row.hydro_mw,row.solar_mw,row.wind_mw];
  const renewableMw=renewable.every(valid)?renewable.reduce((sum,value)=>sum+value,0):null;
  const nuclearMw=valid(row.nuclear_mw)?row.nuclear_mw:0;
  return {time:row.time,import_dependence_pct:total&&completeImports&&valid(imported)?imported/total*100:null,renewable_share_pct:total&&renewableMw!==null?renewableMw/total*100:null,clean_energy_share_pct:total&&renewableMw!==null?(renewableMw+nuclearMw)/total*100:null};
 });
}
function realtimeDispatchRows(readings,forecast){
 const byTime=new Map(readings.map(row=>[row.time,{...row,demand_mw:row.demand_mw??null,supply_mw:row.supply_mw??row.generation_mw??null,shed_mw:row.shed_mw??null}]));
 for(const row of forecast)byTime.set(row.time,{...byTime.get(row.time),...row});
 return [...byTime.values()].sort((a,b)=>a.time.localeCompare(b.time));
}
function intradayDemandForecast(readings, forecast){
 const valid=row=>/^([01]\d|2[0-3]):[0-5]\d$/.test(row.time)&&Number.isFinite(row.demand_mw)&&row.demand_mw>=0;
 const actual=new Map(readings.filter(valid).map(row=>[row.time,row.demand_mw]));
 const latest=[...actual.keys()].sort().at(-1);
 if(!latest)return [];
 const minute=time=>Number(time.slice(0,2))*60+Number(time.slice(3));
 const cutoff=minute(latest);
 const matched=forecast.filter(row=>actual.has(row.time)&&cutoff-minute(row.time)<=240)
  .sort((a,b)=>a.time.localeCompare(b.time)).slice(-3);
 if(matched.length<3||cutoff-minute(matched.at(-1).time)>60)return [];
 const residuals=matched.map(row=>actual.get(row.time)-row.demand_forecast_mw).sort((a,b)=>a-b);
 return forecast.filter(row=>row.time>latest).map(row=>({
  time:row.time,intraday_demand_mw:Math.max(0,row.demand_forecast_mw+residuals[1])
 }));
}
function realTime(){
 const independentStudyPanel=window.BEGDIndependentStudy?.renderToday()||'';
 if(!currentDayData)return independentStudyPanel+`<section class="panel full"><p id="current-status" role="status">${currentDayError?'ERP readings unavailable. Retrying shortly.':'Fetching latest ERP readings…'}</p></section>`;
 const todayDate=currentDayData.today_date||currentDayData.date;
 const latest=currentDayData.source_dates||{},today=shortDate(todayDate),rows=currentDayData.demand_hourly||[],generation=currentDayData.generation_hourly||[],routes=currentDayData.imports||[];
 const dateFor=key=>latest[key]?shortDate(latest[key]):'No data for today';
 const yesterday=realtimeYesterdayDate(),history=currentDayData.forecast_history?.[yesterday]||{},previous=currentDayData.realtime_history?.[yesterday]||{};
 const yesterdayRows=history.demand_hourly||[],previousGeneration=previous.generation_hourly||history.generation_hourly||[],previousRoutes=previous.imports||[];
 const demandForecastFor=window.BEGDIndependentStudy?.realtimeDemandForecast;
 const forecastToday=demandForecastFor?.(todayDate);
 const todayForecast=forecastToday?.adjusted===true?forecastToday.rows:[];
 const previousForecast=yesterday?demandForecastFor?.(yesterday):null;
 const yesterdayForecast=todayForecast.length&&previousForecast?.adjusted===true?previousForecast.rows:[];
 const hasHistory=yesterdayForecast.length||yesterdayRows.length||previousGeneration.length||previousRoutes.some(route=>route.hourly?.length)||history.forecast?.hourly?.length||history.pgcb_forecast?.hourly?.length;
 const yesterdayControl=`<div class="realtime-comparison-controls"><label><input type="checkbox" id="realtime-yesterday"${realtimeYesterday?' checked':''}${hasHistory?'':' disabled'}> Yesterday’s data</label><span class="note" id="realtime-yesterday-status">${esc(shortDate(yesterday))} · ${hasHistory?'all realtime plots · shown before today':'ERP readings unavailable'}</span></div>`;
 const fallback=currentDayData.intraday_demand_baseline;
 const useFallback=!forecastToday?.rows.length&&fallback?.date===todayDate;
 const intradayBase=useFallback?fallback.rows:forecastToday?.rows||[];
 const intraday=latest.demand===todayDate?intradayDemandForecast(rows,intradayBase):[];
 const demandRows=realtimeDispatchRows(rows,[...todayForecast,...intraday]),previousDemandRows=realtimeDispatchRows(yesterdayRows,yesterdayForecast);
 const demandSeries=[{key:'demand_mw',name:'Demand · substation side',color:'#b46c13',marker:'circle'},{key:'supply_mw',name:'Supply · substation side',color:'#71818c',marker:'plus'}];
 if(todayForecast.length||realtimeYesterday&&yesterdayForecast.length)demandSeries.push({key:'demand_forecast_mw',name:'BEGD demand forecast · substation side',color:'#805ca8',dashArray:'6 4',noMarkers:true,defaultVisible:!intraday.length&&forecastToday?.adjusted===true});
 if(intraday.length)demandSeries.push({key:'intraday_demand_mw',name:useFallback?'BEGD intraday demand estimate · ERP baseline':'BEGD intraday demand estimate',color:'#805ca8',dashArray:'6 4',marker:'circle'});
 const dispatchOptions={syncGroup:'realtime-dispatch',sparseRows:true};
 const combinedPanel=panel('Demand and Supply at the Substation side',`Demand / supply ERP page · ${dateFor('demand')} · ${rows.length} readings · substation side`,
  '<div class="realtime-dispatch-plots">'+realtimePlot(demandRows,demandSeries,previousDemandRows,{...dispatchOptions,key:'realtime-demand-supply'})+
  (intraday.length?(useFallback?'<p class="note">The day-ahead model is unavailable. The intraday estimate shifts the ERP demand profile from two days earlier by today’s median error at the three latest matched hours.</p>':'<p class="note">The intraday estimate shifts the remaining day-ahead curve by the median error at the three latest matched ERP hours. The Forecast tab keeps the issued forecast for scoring.</p>'):'')+
  '<h3>Reported load shedding</h3>'+realtimePlot(demandRows,[{key:'shed_mw',name:'Load shedding · substation side',color:'#b95442'}],previousDemandRows,{...dispatchOptions,height:160,key:'realtime-shedding'})+
  '<p class="note">Substation-side load shedding = demand − supply at the same timestamp. Yesterday’s comparison uses the previous calendar day of the snapshot in Bangladesh time.</p>'+
  (!rows.length?'<p class="note">No reported load shedding readings available for today.</p>':'')+'</div>');
 const fuelTypeSeries=[['gas_mw','Gas',colors.Gas],['liquid_mw','Liquid fuel',colors.LiquidFuel],['coal_mw','Coal',colors.Coal],['hydro_mw','Hydro',colors.Hydro],['solar_mw','Solar',colors.Solar],['wind_mw','Wind',colors.Wind],['nuclear_mw','Nuclear',colors.Nuclear]].filter(([key])=>key!=='nuclear_mw'||[...generation,...previousGeneration].some(row=>Number.isFinite(row[key]))).map(([key,name,color])=>({key,name,color,family:'fuel',fuelIcon:({'Gas':'gas-factory.png','Liquid fuel':'HFO.png',Coal:'coal.png',Hydro:'hydroelectricity.png',Solar:'solar.png',Wind:'wind-energy.png',Nuclear:'nuclear-plant.png'})[name]}));
 const showGeneration=generation.length||(realtimeYesterday&&previousGeneration.length);
 const generationDate=`Generation ERP page · ${dateFor('generation')} · ${generation.length} current readings · Liquid fuel is the ERP page's combined category; these hourly readings do not split HFO and HSD`;
 const fuelTypePanel=showGeneration?panel('Generation by fuel type',generationDate,realtimePlot(generation,fuelTypeSeries,previousGeneration,{familyLegend:{family:'fuel',label:'All fuel types'},key:'realtime:gas_mw'})):'';
 const routeColors=['#347baf','#c48722','#b95442','#36a77b'];
 const routeNames=[...new Set([...routes,...(realtimeYesterday?previousRoutes:[])].filter(route=>route.hourly?.length).map(route=>route.name))].sort((a,b)=>{const order=['Bheramara HVDC','Tripura','Adani','Nepal'];return (order.includes(a)?order.indexOf(a):4)-(order.includes(b)?order.indexOf(b):4)||a.localeCompare(b)});
 const importRows=realtimeImportRows(routes,routeNames),previousImportRows=realtimeImportRows(previousRoutes,routeNames);
 const importSeries=routeNames.map((name,index)=>({key:'import_'+index,name:importRouteName(name),color:routeColors[index%routeColors.length],family:'import'}));
 const importCaption=`ERP import and generation pages · ${today} · ${routeNames.length} routes`;
 const totalImportsPanel=routeNames.length?panel('Total imports',importCaption,realtimePlot(importRows,[{key:'total_import_mw',name:'Total imports',color:'#263238'}],previousImportRows,{key:'realtime:total_import_mw'})):'';
 const importsByRoutePanel=routeNames.length?panel('Imports by route',importCaption,realtimePlot(importRows,importSeries,previousImportRows,{familyLegend:{family:'import',label:'All import routes'},wrapLegend:true,key:'realtime:import_0'})):'';
 const shareRows=realtimeShares(generation,routes,importRows),previousShareRows=realtimeShares(previousGeneration,previousRoutes,previousImportRows);
 const sharePanel=showGeneration?panel(energyShareTitle,'Hourly share of total generation, including imports · Import dependence = total imports / total generation · Renewable share = (domestic hydro + solar + wind) / total generation · Clean energy share = (domestic hydro + solar + wind + nuclear) / total generation · Imported renewables are not classified',realtimePlot(shareRows,energyShareSeries,previousShareRows,{unit:'%',key:'realtime:import_dependence_pct'}),'%'):'';
 const refreshNote=currentDayData.delivery==='static'?'Checks for newer published snapshots every three minutes; site builds are scheduled every 15 minutes and may be delayed.':'Checks ERP readings every three minutes.';
 const oldSnapshot=currentDayData.delivery==='static'&&Date.now()-Date.parse(currentDayData.updated_at)>90*60000;
 const refreshWarning=(currentDayData.snapshot_refresh_failed?' Could not check for newer data; showing the last available readings.':'')+(oldSnapshot?' This snapshot is over 90 minutes old; a newer publication may be pending.':'');
 const feeds=window.BEGDDataStatus?.realtimeFeeds?.(currentDayData)||[];
 const delayed=feeds.filter(feed=>feed.delayed).map(feed=>feed.label);
 const feedStatus=feeds.length?`<p class="note"><strong>Latest source readings (BST)</strong> · ${feeds.map(feed=>esc(feed.label+' '+(feed.reading||'unavailable'))).join(' · ')}.${delayed.length?` Over two hours old: ${esc(delayed.join(', '))}.`:''}</p>`:'';
 const panels=`${combinedPanel}${independentStudyPanel}${sharePanel}${fuelTypePanel}${totalImportsPanel}${importsByRoutePanel}`;
 return `<p class="note" id="current-status" role="status">Snapshot date · ${esc(today)} Bangladesh time. Current readings use this snapshot date; the optional yesterday comparison uses its previous calendar day. ${esc(refreshNote)}${esc(refreshWarning)}</p>${feedStatus}${yesterdayControl}${panels?`<div class="grid realtime-grid">${panels}</div>`:'<p class="note">No ERP readings are available for today.</p>'}<p class="note">Sources: ${(currentDayData.source_urls||[]).map((url,i)=>`<a href="${esc(url)}" target="_blank" rel="noopener">${['Demand / supply / load shedding','Generation by source','India imports'][i]||'ERP source'}</a>`).join(' · ')}</p>`
}
function substationKey(name){return String(name||'').toLowerCase().replace(/[^a-z0-9]/g,'')}
function substationRowKey(row){return `${substationKey(row.name)}|${row.voltage_class||''}`}
function substationRows(report){
 const rows=new Map();
 for(const voltage of report.voltages||[]){
  const key=`${substationKey(voltage.name)}|${voltage.voltage_class}`;
  rows.set(key,{name:voltage.name,voltage_class:voltage.voltage_class,...voltage,load_mw:null,load_time:null});
 }
 for(const load of report.substations||[]){
  const matches=[...rows.values()].filter(row=>substationKey(row.name)===substationKey(load.name));
  if(matches.length){matches.forEach(row=>{row.load_mw=load.load_mw;row.load_time=load.time})}
  else{
   const key=`${substationKey(load.name)}|`;
   rows.set(key,{name:load.name,voltage_class:'',load_mw:load.load_mw,load_time:load.time});
  }
 }
 return [...rows.values()];
}
function substations(){
 const rows=data.substations||[],volts=data.voltages||[],classes=[...new Set(volts.map(v=>v.voltage_class))];
 return `<div class="metrics">${metric('Substations reporting load',rows.length,'','P3 · daily maximum load')}${metric('Highest served load',fmt(Math.max(...rows.map(r=>r.load_mw)),1),'MW','Across listed grid substations')}${metric('Voltage classes',classes.length,'','400 kV · 230 kV · 132 kV')}${metric('Voltage readings',volts.length,'','Maximum and minimum by station')}</div>${window.BEGDVoltageBands.render(volts,data.date)}<section class="panel full"><div class="panel-head"><div><h2>Substation load and voltage</h2><p>Daily maximum served load and voltage range by station and class</p></div><span class="tag">P3 · MW / VOLTAGE · KV</span></div><div class="toolbar"><input id="substation-search" type="search" placeholder="Search substations" aria-label="Search substations"><select id="substation-sort" aria-label="Sort substations"><option value="load_mw">Highest load ↓</option><option value="name">Station name A–Z</option></select><select id="voltage-class" aria-label="Filter voltage class"><option value="">All voltage classes</option>${classes.map(v=>`<option>${esc(v)}</option>`).join('')}</select></div><p class="count" id="substation-count"></p><div class="table-wrap substation-table-scroll" tabindex="0" role="region" aria-label="Scrollable substation load and voltage"><table><thead><tr><th>Substation</th><th>Class</th><th class="num">Maximum load MW</th><th>Peak time · BST</th><th class="num">Maximum kV</th><th>Time · BST</th><th class="num">Minimum kV</th><th>Time · BST</th></tr></thead><tbody id="substation-rows"></tbody></table></div><p class="note">Source: P3, “Maximum Load Served by Different Grid Sub-Stations,” and Voltage sheet. Selected report values appear first; comparison values are listed underneath with their report label.</p></section>`
}
function historyCalendar(days,end,count){
 const byDate=new Map((days||[]).map(row=>[row.date,row])),last=Date.parse(end+'T00:00:00Z');
 return Array.from({length:count},(_,index)=>{const date=new Date(last-(count-1-index)*86400000).toISOString().slice(0,10);return {...(byDate.get(date)||{}),date,history_index:index,label:shortDate(date)}});
}
function substationHistoryTicks(rows){
 const positions=[0,Math.floor((rows.length-1)/2),rows.length-1];
 return [...new Set(positions)].map(index=>({history_index:index,label:shortDate(rows[index].date)}));
}
async function loadSubstationHistoryIndex(){
 if(substationHistoryIndex)return substationHistoryIndex;
 if(!substationHistoryIndexLoad)substationHistoryIndexLoad=fetch('entity-history/index.json').then(response=>{if(!response.ok)throw Error('unavailable');return response.json()}).then(index=>{if(index.version!==1||!Array.isArray(index.substations))throw Error('invalid');substationHistoryIndex=index;return index}).catch(error=>{substationHistoryIndexLoad=null;throw error});
 return substationHistoryIndexLoad;
}
function substationHistoryShell(row){
 return `<div class="substation-detail" id="substation-detail" aria-live="polite"><div class="substation-detail-heading"><div><h3>${esc(row.name)}${row.voltage_class?' · '+esc(row.voltage_class):''}</h3><p>Daily station history ending on the selected operating date</p></div><div class="substation-history-window" role="group" aria-label="Substation history date range">${[7,30,365].map(days=>`<button type="button" data-substation-history-days="${days}" aria-pressed="${substationHistoryDays===days}">${days}d</button>`).join('')}</div></div><div class="substation-history-charts" data-substation-history-charts><p role="status">Loading substation history…</p></div></div>`;
}
async function showSubstationHistory(row){
 const host=$('#substation-detail');if(!host)return;
 const requested=substationRowKey(row)+'|'+substationHistoryDays;host.dataset.request=requested;
 try{
  const index=await loadSubstationHistoryIndex();
  const meta=index.substations.find(item=>substationKey(item.name)===substationKey(row.name)&&(item.voltage_class||'')===(row.voltage_class||''));
  if(!meta)throw Error('missing');
  if(!substationHistoryRecords.has(meta.id))substationHistoryRecords.set(meta.id,fetch(`entity-history/substations/${meta.id}.json`).then(response=>{if(!response.ok)throw Error('unavailable');return response.json()}).catch(error=>{substationHistoryRecords.delete(meta.id);throw error}));
  const record=await substationHistoryRecords.get(meta.id);if(!host.isConnected||host.dataset.request!==requested)return;
  const end=data.date<index.end_date?data.date:index.end_date,rows=historyCalendar(record.days,end,substationHistoryDays),ticks=substationHistoryTicks(rows),xMax=Math.max(1,rows.length-1);
  const loadSeries=[{key:'load_mw',name:'Maximum load',color:'#147d58',marker:'circle'}];
  const voltageSeries=[{key:'max_kv',name:'Maximum kV',color:'#d88931',marker:'triangle'},{key:'min_kv',name:'Minimum kV',color:'#4e9acb',marker:'triangle-down'}];
  host.querySelector('[data-substation-history-charts]').innerHTML=`<section><h4>Maximum load</h4>${chart(rows,loadSeries,{key:'substations:'+meta.id+':load',unit:'MW',xKey:'history_index',xMax,xTicks:ticks,preserveGaps:true,contextLabel:'Operating date',height:220})}</section><section><h4>Maximum and minimum voltage</h4>${chart(rows,voltageSeries,{key:'substations:'+meta.id+':voltage',unit:'kV',xKey:'history_index',xMax,xTicks:ticks,preserveGaps:true,contextLabel:'Operating date',height:220})}</section><p class="note">Maximum load: P3 daily maximum served load. Voltage: daily maximum and minimum from the Voltage sheet. Missing reporting days remain gaps.</p>`;
  setupCharts('substations',host.querySelectorAll('.interactive-chart'));
 }catch(error){
  if(!host.isConnected||host.dataset.request!==requested)return;
  host.querySelector('[data-substation-history-charts]').innerHTML='<p role="status">Historical readings are unavailable for this station.</p><button type="button" data-substation-history-retry>Retry history</button>';
  host.querySelector('[data-substation-history-retry]').addEventListener('click',()=>showSubstationHistory(row));
 }
}
function updateSubstations(){
 if(!$('#substation-rows'))return;
 const query=$('#substation-search').value.toLowerCase(),sort=$('#substation-sort').value,voltageClass=$('#voltage-class').value;
 const allRows=substationRows(data);
 const rows=allRows.filter(row=>(!voltageClass||row.voltage_class===voltageClass)&&row.name.toLowerCase().includes(query)).sort((a,b)=>sort==='name'?a.name.localeCompare(b.name):(b.load_mw??-Infinity)-(a.load_mw??-Infinity));
 const comparisons=comparisonSources();
 $('#substation-count').textContent=`${rows.length} of ${allRows.length} station and voltage-class records`;
 const comparisonValues=(row,field)=>{
  const stationKey=substationKey(row.name);
  return comparisons.map(([day,report])=>{
   const label=day==='highest'?'highest gen.':day;
   const load=(report.substations||[]).find(item=>substationKey(item.name)===stationKey);
   const voltage=(report.voltages||[]).find(item=>substationKey(item.name)===stationKey&&(!row.voltage_class||item.voltage_class===row.voltage_class));
   let value;
   if(field==='load')value=load?`${fmt(load.load_mw,1)} MW`:'—';
   else if(field==='load_time')value=load?esc(load.time):'—';
   else if(field==='max_kv')value=voltage?`${fmt(voltage.max_kv)} kV`:'—';
   else if(field==='max_time')value=voltage?esc(voltage.max_time):'—';
   else if(field==='min_kv')value=voltage?`${fmt(voltage.min_kv)} kV`:'—';
   else value=voltage?esc(voltage.min_time):'—';
   return `<br><small>${value} (${esc(label)})</small>`;
  }).join('');
 };
 $('#substation-rows').innerHTML=rows.map(row=>{const key=substationRowKey(row),selected=key===selectedSubstationKey;return `<tr class="substation-row${selected?' active':''}" data-substation="${encodeURIComponent(key)}" tabindex="0" role="button" aria-expanded="${selected}" aria-label="${selected?'Collapse':'Expand'} history for ${esc(row.name)}${row.voltage_class?' '+esc(row.voltage_class):''}"><td class="name">${esc(row.name)}</td><td>${esc(row.voltage_class||'—')}</td><td class="num">${fmt(row.load_mw,1)}${comparisonValues(row,'load')}</td><td>${esc(row.load_time||'—')}${comparisonValues(row,'load_time')}</td><td class="num">${fmt(row.max_kv)}${comparisonValues(row,'max_kv')}</td><td>${esc(row.max_time||'—')}${comparisonValues(row,'max_time')}</td><td class="num">${fmt(row.min_kv)}${comparisonValues(row,'min_kv')}</td><td>${esc(row.min_time||'—')}${comparisonValues(row,'min_time')}</td></tr>${selected?`<tr class="substation-expanded"><td colspan="8">${substationHistoryShell(row)}</td></tr>`:''}`}).join('')||'<tr><td colspan="8" class="empty">No substations match these filters.</td></tr>';
 $('#substation-rows').querySelectorAll('.substation-row').forEach(tableRow=>{const activate=()=>{const key=decodeURIComponent(tableRow.dataset.substation);selectedSubstationKey=selectedSubstationKey===key?null:key;updateSubstations()};tableRow.addEventListener('click',activate);tableRow.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();activate()}})});
 const selected=rows.find(row=>substationRowKey(row)===selectedSubstationKey);
 if(selected){$('#substation-detail').querySelectorAll('[data-substation-history-days]').forEach(button=>button.addEventListener('click',()=>{substationHistoryDays=Number(button.dataset.substationHistoryDays);updateSubstations()}));showSubstationHistory(selected)}
}
function operationsFlowComparison(report,sources){
 const circuits=[{key:'ishwardi_ghorashal',name:'Ishurdi–Ghorashal',color:'#1976b9'},{key:'sirajganj_sreepur',name:'Sirajganj–Sreepur',color:'#c48722'},{key:'gopalganj_aminbazar',name:'Gopalganj–Aminbazar',color:'#b95442'}];
 const reports=[['selected',report],...sources];
 const times=[...new Set(reports.flatMap(([,item])=>(item.operations?.ewic||[]).map(row=>row.time)))].sort();
 const rows=times.map(time=>({time})),series=[];
 for(const [source,item] of reports){
  const byTime=new Map((item.operations?.ewic||[]).map(row=>[row.time,row]));
  for(const circuit of circuits){
   const key=source==='selected'?circuit.key:circuit.key+'_'+source;
   rows.forEach(row=>{const value=byTime.get(row.time)?.[circuit.key];row[key]=typeof value==='number'&&Number.isFinite(value)?value:null;});
   series.push({...circuit,color:window.BEGDEWICMap?.circuitColors?.[circuit.key]||circuit.color,key,source,name:circuit.name+' · '+(source==='selected'?'Selected day':dayLabel(source))+' ('+shortDate(item.date)+')'});
  }
 }
 return {rows,series};
}
let ewicChartObserver=null;
function setupEWICChartSize(){
 const column=document.querySelector('.ewic-chart-column');
 if(!column||typeof ResizeObserver==='undefined')return;
 ewicChartObserver=new ResizeObserver(()=>{
  const wrapper=column.querySelector('.interactive-chart'),svg=wrapper?.querySelector('svg.chart');
  if(!svg||!wrapper.isConnected)return;
  const width=Math.round(svg.clientWidth),height=Math.round(svg.clientHeight);
  const model=chartData.get(wrapper.dataset.chart);
  if(!model||width<100||height<100||model.width===width&&model.height===height)return;
  // Redraw at the actual plot dimensions; do not stretch SVG text or markers.
  refreshChart(wrapper,'operations',{width,height});
 });
 ewicChartObserver.observe(column);
}
function highlightEWICMoment(stop){
 const wrapper=document.querySelector('.ewic-chart-column .interactive-chart');if(!wrapper)return;
 wrapper.ewicMoment=stop;
 const model=chartData.get(wrapper.dataset.chart),svg=wrapper.querySelector('svg.chart');if(!model||!svg)return;
 const keys=new Set(stop?.reasons.flatMap(reason=>reason.keys)||[]);
 const groups=[...wrapper.querySelectorAll('.chart [data-series]')];
 groups.forEach(group=>{
  const key=group.dataset.series;
  group.classList.toggle('ewic-series-focused',keys.has(key));
  group.classList.toggle('ewic-series-muted',keys.size>0&&!keys.has(key));
 });
 wrapper.querySelectorAll('[data-ewic-chart-focus]').forEach(node=>node.remove());
 if(!stop)return;
 const bounds=model.plotBounds,layer=document.createElementNS('http://www.w3.org/2000/svg','g');
 layer.setAttribute('data-ewic-chart-focus','');layer.setAttribute('pointer-events','none');
 const add=(tag,attrs)=>{const node=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const [key,value] of Object.entries(attrs))node.setAttribute(key,String(value));layer.append(node);return node};
 const x=model.x({time:stop.time});
 add('line',{x1:x,x2:x,y1:bounds.top,y2:bounds.bottom,class:'ewic-event-cursor'});
 add('text',{x:Math.max(bounds.left+3,Math.min(bounds.right-64,x+7)),y:bounds.top+17,class:'ewic-event-label'}).textContent=stop.time+' BST';
 svg.append(layer);
}
function operations(){
 const op=data.operations||{},flows=op.ewic||[],eastWest=op.east_west||{};
 const comparedFlows=operationsFlowComparison(data,comparisonSources());
 const shutdownTable=(rows,label)=>`<section class="panel"><div class="panel-head"><div><h2>${label}</h2><p>Unavailable generation capacity listed in P1</p></div><span class="tag">${rows.length} UNITS</span></div><div class="table-wrap"><table><thead><tr><th>Power station / unit</th><th class="num">Capacity MW</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(r.name)}</td><td class="num">${fmt(r.capacity_mw,1)}</td></tr>`).join('')||'<tr><td colspan="2" class="empty">No entries reported.</td></tr>'}</tbody></table></div></section>`;
 const events=(op.events||[]).map(event=>({...event,category:window.BEGDOperationalEvents?.classify(event.description)||'review'}));
 const categories=[...new Map(events.map(event=>[event.category,window.BEGDOperationalEvents?.categoryLabel(event.description)||'Unclassified / Source Fragment'])).entries()].sort((a,b)=>a[1].localeCompare(b[1]));
 const categoryCounts=new Map(categories.map(([id])=>[id,0]));
 events.forEach(event=>categoryCounts.set(event.category,(categoryCounts.get(event.category)||0)+1));
 if(dailyEventCategory&&!categories.some(([id])=>id===dailyEventCategory))dailyEventCategory='';
 const visibleEvents=events.filter(event=>!dailyEventCategory||event.category===dailyEventCategory).length;
 const eventTable=`<section class="panel full"><div class="panel-head"><div><h2>Daily event log</h2><p>Outage, restoration, and operating notes from the report</p></div><span class="tag">${events.length} EVENTS</span></div><div class="table-wrap compact-report-table event-log-scroll" tabindex="0" role="region" aria-label="Scrollable daily event log"><table><thead><tr><th>Outage / event time</th><th>Restoration</th><th><label class="daily-event-category-filter">Category<select data-daily-event-category aria-label="Filter daily event log by category"${events.length?'':' disabled'}><option value="">All categories (${events.length})</option>${categories.map(([id,label])=>`<option value="${esc(id)}"${id===dailyEventCategory?' selected':''}>${esc(label)} (${categoryCounts.get(id)||0})</option>`).join('')}</select></label></th><th>Description</th></tr></thead><tbody>${events.map(e=>`<tr data-daily-event-row data-event-category="${esc(e.category)}"${dailyEventCategory&&e.category!==dailyEventCategory?' hidden':''}><td>${esc(e.outage_time)}</td><td>${esc(e.restoration_time)}</td><td class="event-category">${esc(window.BEGDOperationalEvents?.categoryLabel(e.description))}</td><td class="remarks">${esc(e.description)}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">No event entries reported.</td></tr>'}</tbody></table></div><p class="note" data-daily-event-filter-count role="status" aria-live="polite">${visibleEvents} of ${events.length} entries shown</p><p class="note">Entries retain the report’s outage and restoration times. Wrapped descriptions from adjacent workbook rows are joined. Blank time or restoration values remain shown as em dashes where the workbook did not report a value.</p><p class="note">Source sheet: P1, “Status of unavailable Power Plant” and “Event Summary.”</p></section>`;
 return `<div class="metrics">${metric('Planned shutdown capacity',fmt((op.planned_shutdowns||[]).reduce((n,r)=>n+r.capacity_mw,0),1),'MW',`${(op.planned_shutdowns||[]).length} reported units`)}${metric('Forced shutdown capacity',fmt((op.forced_shutdowns||[]).reduce((n,r)=>n+r.capacity_mw,0),1),'MW',`${(op.forced_shutdowns||[]).length} reported units`)}${metric('East → west energy',fmt(eastWest.energy_east_to_west_kwh==null?null:eastWest.energy_east_to_west_kwh/1000,2),'MWh','P1 daily total')}${metric('West → east energy',fmt(eastWest.energy_west_to_east_kwh==null?null:eastWest.energy_west_to_east_kwh/1000,2),'MWh','P1 daily total')}</div><div class="grid">${shutdownTable(op.planned_shutdowns||[],'Planned shutdowns')}${shutdownTable(op.forced_shutdowns||[],'Forced shutdowns')}</div>${window.BEGDEWICMap?.render(chart(comparedFlows.rows,comparedFlows.series,{wrapLegend:true,height:360,xMax:1440,key:'ewic-flow'}),window.BEGDMetricMethods?.render('Largest listed circuit flow',{report:data})||'')||panel('East–west interconnector flows','Hourly active power on three EWIC circuits · selected and comparison operating dates',chart(comparedFlows.rows,comparedFlows.series,{wrapLegend:true}))}${window.BEGDEventChronograph?.render(events,data.hourly||[],eventTable,data.date)||eventTable}`
}
function filterDailyEvents(control){
 dailyEventCategory=control.value;
 const wrap=control.closest('.event-log-scroll');
 const rows=[...wrap.querySelectorAll('[data-daily-event-row]')];
 rows.forEach(row=>{row.hidden=Boolean(dailyEventCategory&&row.dataset.eventCategory!==dailyEventCategory)});
 wrap.scrollTop=0;
 const count=wrap.parentElement.querySelector('[data-daily-event-filter-count]');
 if(count)count.textContent=`${rows.filter(row=>!row.hidden).length} of ${rows.length} entries shown`;
}
function largestCircuitFlow(flows){
 let largest=null;
 for(const row of flows)for(const key of ['ishwardi_ghorashal','sirajganj_sreepur','gopalganj_aminbazar']){
  const value=row[key];if(typeof value!=='number'||!Number.isFinite(value))continue;
  if(!largest||Math.abs(value)>largest.magnitude)largest={key,time:row.time,value,magnitude:Math.abs(value)};
 }
 return largest;
}
let forecastSort={key:null,direction:'asc'};
const forecastColumns=[['name','Power station / unit'],['fuel','Fuel'],['producer','Producer'],['capacity_mw','Capacity MW'],['forecast_day_mw','Forecast day','day'],['forecast_evening_mw','Forecast evening','evening'],['effective_day_mw','Effective day','day'],['effective_evening_mw','Effective evening','evening'],['remarks','Remarks']];
function sortForecastRows(rows,sort=forecastSort){
 if(!sort.key)return rows.slice();
 const numeric=sort.key.endsWith('_mw'),direction=sort.direction==='desc'?-1:1;
 return rows.slice().sort((a,b)=>{
  const av=a[sort.key],bv=b[sort.key],missing=v=>v==null||(numeric&&(typeof v!=='number'||!Number.isFinite(v)));
  if(missing(av)||missing(bv))return Number(missing(av))-Number(missing(bv));
  return direction*(numeric?av-bv:String(av).localeCompare(String(bv),'en',{numeric:true,sensitivity:'base'}));
 });
}
function forecastTableRows(rows){return rows.map(r=>`<tr>${forecastColumns.map(([key])=>`<td class="${key==='name'?'name':key==='remarks'?'remarks':key.endsWith('_mw')?'num':''}">${key.endsWith('_mw')?fmt(r[key],1):esc(r[key])}</td>`).join('')}</tr>`).join('')||'<tr><td colspan="9" class="empty">No units match these filters.</td></tr>'}
function forecast(){
 const totals=(data.forecast||{}).totals||{},rows=data.forecast?.plants||[];
 return `<div class="metrics forecast-metrics">${metric('Forecast available · day peak',fmt(totals.forecast_day_mw),'MW','All generating units')}${metric('Forecast available · evening peak',fmt(totals.forecast_evening_mw),'MW','All generating units')}${metric('Effective available · day peak',fmt(totals.effective_day_mw),'MW','After report adjustments')}${metric('Effective available · evening peak',fmt(totals.effective_evening_mw),'MW','After report adjustments')}</div><section class="panel full"><div class="panel-head"><div><h2>Generation availability forecast</h2><p>Forecast for ${esc(shortDate(data.forecast?.date))} · day and evening peak values by generating unit</p></div><span class="tag">FORECAST · MW</span></div><div class="toolbar"><input id="forecast-search" type="search" placeholder="Search plant, fuel, producer, or remark" aria-label="Search forecast units"><select id="forecast-fuel" aria-label="Filter fuel"><option value="">All fuels</option>${[...new Set(rows.map(r=>r.fuel))].sort().map(f=>`<option>${esc(f)}</option>`).join('')}</select></div><p class="count" id="forecast-count"></p><div class="table-wrap compact-report-table forecast-table-scroll" tabindex="0" role="region" aria-label="Scrollable generation availability forecast"><table class="forecast-table"><thead><tr>${forecastColumns.map(([key,label,peak])=>`<th scope="col" aria-sort="none" class="${key.endsWith('_mw')?'num':''}"><button type="button" data-forecast-sort="${key}" aria-label="Sort by ${label}">${peak?peakIcon(peak):''}${label}<span data-sort-indicator aria-hidden="true">↕</span></button></th>`).join('')}</tr></thead><tbody id="forecast-rows">${forecastTableRows(rows)}</tbody></table></div><p class="note">Source: Forecast sheet. Forecast available generation and effective available generation are the workbook’s published values. This view does not estimate future output.</p></section>`+(window.BEGDIndependentStudy?.render(data.date)||'')+(window.BEGDIndependentStudy?.renderPerformance?.()||'')
}
function updateForecast(){
 if(!$('#forecast-rows'))return;
 const query=$('#forecast-search').value.toLowerCase(),fuel=$('#forecast-fuel').value;
 const rows=sortForecastRows((data.forecast?.plants||[]).filter(r=>(!fuel||r.fuel===fuel)&&[r.name,r.fuel,r.producer,r.remarks].join(' ').toLowerCase().includes(query)));
 $('#forecast-count').textContent=`${rows.length} of ${(data.forecast?.plants||[]).length} generating units`;
 $('#forecast-rows').innerHTML=forecastTableRows(rows);
 document.querySelectorAll('[data-forecast-sort]').forEach(button=>{
  const active=button.dataset.forecastSort===forecastSort.key;
  button.closest('th').setAttribute('aria-sort',active?(forecastSort.direction==='asc'?'ascending':'descending'):'none');
  button.querySelector('[data-sort-indicator]').textContent=active?(forecastSort.direction==='asc'?'↑':'↓'):'↕';
 });
}
function reportSubtitle(view,report){
 const dateLabel=d=>d?new Date(d+'T12:00:00+06:00').toLocaleDateString('en-GB',{day:'numeric',month:'long',year:'numeric',timeZone:'Asia/Dhaka'}):'unavailable';
 if(view==='realtime'){
  const snapshotDate=currentDayData?.today_date||currentDayData?.date;
  return `<span class="operating-date-highlight">${snapshotDate?'Snapshot date '+esc(dateLabel(snapshotDate)):'Snapshot date unavailable'}</span><span class="report-date-context">Displayed ERP snapshot · All times Bangladesh time</span>`;
 }
 if(view==='forecast')return `<span class="operating-date-highlight">BEGD forecasts and PGCB scenarios</span><span class="report-date-context">Workbook availability forecast for ${esc(dateLabel(report.forecast?.date))} · Report published ${esc(dateLabel(report.published_date||report.date))} · Actuals in this workbook cover ${esc(dateLabel(report.date))} · All times Bangladesh time</span>`;
 return `<span class="operating-date-highlight">Operating date ${esc(dateLabel(report.date))}</span><span class="report-date-context">Report published ${esc(dateLabel(report.published_date||report.date))} · All times Bangladesh time</span>`;
}
function stackedAreaChart(rows,series){
 series=series.map(item=>({...item,defaultVisible:chartVisibility.has('en-curve:en-curve|'+item.key)?chartVisibility.get('en-curve:en-curve|'+item.key):item.defaultVisible}));
 const visible=series.filter(item=>item.defaultVisible!==false);
 const scaleRows=rows.map(row=>({...row,stack_total:visible.reduce((sum,item)=>sum+(Number(row[item.key])||0),0)}));
 const measuredScale=chartScale(scaleRows,[{key:'stack_total'}]);
 const areaStep=1000;
 const scale={...measuredScale,min:0,max:Math.ceil(measuredScale.max/areaStep)*areaStep,step:areaStep};
 const W=window.innerWidth<600?420:800,H=500,L=window.innerWidth<600?96:58,R=15,T=14,B=window.innerWidth<600?42:82;
 const x=row=>L+(parseInt(row.time)*60+parseInt(row.time.slice(3)))/1380*(W-L-R);
 const y=value=>H-B-(value-scale.min)/(scale.max-scale.min)*(H-T-B);
 const id='plot-'+(++chartId);
 const stackSeries=series.filter(item=>item.key!=='shortage_mw').concat(series.filter(item=>item.key==='shortage_mw'));
 chartData.set(id,{rows,series:stackSeries,x,width:W,stackedArea:true,scope:'en-curve:en-curve',enCurve:true,redraw:()=>stackedAreaChart(rows,series)});
 const hatchDefs='<defs>'+series.map((item,index)=>hatchPattern('hatch-'+id+'-'+index,item,index)).join('')+'</defs>';
 let body=hatchDefs+(window.BEGDDaylight?.bands(data?.date,{left:L,right:W-R,top:T,bottom:H-B,maxMinute:1380})||'');
 let tick=0;
 for(let value=0;value<=scale.max;value+=scale.step,tick++){
  const position=y(value);
  body+='<line class="axis" data-tick-line="'+tick+'" x1="'+L+'" x2="'+(W-R)+'" y1="'+position+'" y2="'+position+'"/><text data-tick-label="'+tick+'" x="'+(L-8)+'" y="'+(position+4)+'" text-anchor="end">'+fmt(value)+'</text>';
 }
 const tickHours=window.innerWidth<600?[0,8,16,23]:Array.from({length:24},(_,hour)=>hour);
 for(const hour of tickHours){
  const time=String(hour).padStart(2,'0')+':00',position=x({time}),labelY=H-8;
  const placement=window.innerWidth<600?`text-anchor="${hour===0?'start':hour===23?'end':'middle'}"`:`text-anchor="end" transform="rotate(-45 ${position} ${labelY})"`;
  body+=`<text x="${position}" y="${labelY}" ${placement}>${time}</text>`;
 }

 const cumulative=rows.map(()=>0);
 for(const seriesItem of stackSeries){
  const isVisible=seriesItem.defaultVisible!==false;
  body+='<g data-series="'+esc(seriesItem.key)+'"'+(isVisible?'':' style="display:none"')+'>';
  if(isVisible){
   const lower=cumulative.slice();
   const upper=rows.map((row,index)=>lower[index]+(Number(row[seriesItem.key])||0));
   const upperPoints=upper.map((value,index)=>x(rows[index])+','+y(value));
   const lowerPoints=lower.map((value,index)=>x(rows[index])+','+y(value)).reverse();
   body+='<polygon points="'+upperPoints.concat(lowerPoints).join(' ')+'" fill="url(#hatch-'+id+'-'+series.indexOf(seriesItem)+')" stroke="'+seriesItem.color+'" stroke-width="1"><title>'+esc(seriesItem.name)+'</title></polygon>';
   upper.forEach((value,index)=>{cumulative[index]=value});
  }
  body+='</g>';
 }
 rows.forEach((row,index)=>{
  const left=index===0?L:(x(rows[index-1])+x(row))/2;
  const right=index===rows.length-1?W-R:(x(row)+x(rows[index+1]))/2;
  const label=stackSeries.slice().reverse().map(item=>item.name+': '+fmt(row[item.key],2)+' MW').join(', ');
  body+='<rect class="chart-hit" data-point="'+index+'" x="'+left+'" y="'+T+'" width="'+(right-left)+'" height="'+(H-T-B)+'" fill="transparent" tabindex="0" role="button" aria-label="'+esc(row.time+': '+label)+'"/>';
 });
 const controls='<div class="dispatch-chart-style"><label>Chart style <select data-chart-style="en-curve"><option value="area" selected>Stacked area</option><option value="line">Line chart</option></select></label></div>';
 return '<div class="interactive-chart en-curve-chart" data-chart="'+id+'">'+controls+'<svg class="chart" viewBox="0 0 '+W+' '+H+'" role="group" aria-label="Half-hourly generation by source and shortage, stacked in megawatts"><title>Half-hourly generation by source and shortage, stacked in MW</title>'+body+'<line class="chart-cursor" y1="'+T+'" y2="'+(H-B)+'" hidden/></svg><div class="chart-tooltip" role="status" hidden></div>'+(window.BEGDDaylight?.legend(data?.date)||'')+chartLegend(series,false,true,energyCurveLegend)+'<p class="chart-help"><span class="chart-mouse-help">Hover or focus the chart for values. Use the legend to select series.</span><span class="chart-touch-help">Tap the chart, then drag sideways to explore values. Tap outside to close.</span></p></div>';
}
function energyCurveHourlyTable(rows,series,totals={},mode='energy'){
 const sources=series.slice(),tableSources=sources.filter(source=>source.key!=='shortage_mw'),generationSources=sources.filter(source=>source.key!=='shortage_mw'),shortageSources=sources.filter(source=>source.key==='shortage_mw');
 const hours=Array.from({length:24},(_,hour)=>({hour,values:Object.fromEntries(sources.map(source=>[source.key,0])),mwValues:Object.fromEntries(sources.map(source=>[source.key,null]))}));
 for(const row of rows){
  const time=String(row.time),hour=Number(time.slice(0,2));
  if(!Number.isInteger(hour)||hour<0||hour>=24)continue;
  for(const source of sources){
   const mw=Number(row[source.key]);
   if(Number.isFinite(mw)){
    hours[hour].values[source.key]+=mw*0.5;
    if(time.slice(3,5)==='00')hours[hour].mwValues[source.key]=mw;
   }
  }
 }
 const sumFor=(values,group)=>group.reduce((sum,source)=>sum+(Number(values[source.key])||0),0);
 const rawTotals=Object.fromEntries(sources.map(source=>[source.key,hours.reduce((sum,hour)=>sum+hour.values[source.key],0)]));
 const rawGenerated=generationSources.reduce((sum,source)=>sum+rawTotals[source.key],0);
 const rawShortage=shortageSources.reduce((sum,source)=>sum+rawTotals[source.key],0);
 const publishedGenerated=totals.energy_generated_mwh,publishedShortage=totals.energy_not_served_mwh;
 const hasGenerated=Number.isFinite(publishedGenerated)&&publishedGenerated>=0,hasShortage=Number.isFinite(publishedShortage)&&publishedShortage>=0;
 const generatedScale=hasGenerated&&rawGenerated>0?publishedGenerated/rawGenerated:1;
 const shortageScale=hasShortage&&rawShortage>0?publishedShortage/rawShortage:1;
 const roundTenth=value=>Math.round((value+Number.EPSILON)*10)/10;
 for(const source of sources){
  const factor=source.key==='shortage_mw'?shortageScale:generatedScale;
  for(const hour of hours)hour.values[source.key]=roundTenth(hour.values[source.key]*factor);
 }
 const sourceTotals=Object.fromEntries(sources.map(source=>[source.key,hours.reduce((sum,hour)=>sum+hour.values[source.key],0)]));
 const reconcileGroup=(group,target)=> {
  if(!group.length||!Number.isFinite(target)||target<0)return;
  const difference=roundTenth(roundTenth(target)-sumFor(sourceTotals,group));
  if(Math.abs(difference)<0.05)return;
  const largest=group.slice().sort((a,b)=>sourceTotals[b.key]-sourceTotals[a.key])[0];
  for(let index=hours.length-1;index>=0;index--){
   if(hours[index].values[largest.key]!==0){hours[index].values[largest.key]=roundTenth(hours[index].values[largest.key]+difference);break}
  }
  sourceTotals[largest.key]=hours.reduce((sum,hour)=>sum+hour.values[largest.key],0);
 };
 if(hasGenerated)reconcileGroup(generationSources,publishedGenerated);
 if(hasShortage)reconcileGroup(shortageSources,publishedShortage);
 const isMw=mode==='mw',hourlyUnit=isMw?'MW':'MWh',title=isMw?'Hourly MW by source':'Hourly energy by source';
 const rowMarkup=hours.map(hour=>{
  const values=isMw?hour.mwValues:hour.values;
  const precision=isMw?2:1;
  const cells=tableSources.map(source=>'<td'+(source.key==='shortage_mw'?' class="energy-curve-shortage"':'')+'>'+fmt(values[source.key],precision)+'</td>').join('');
  const generationTotal=fmt(sumFor(values,generationSources),precision);
  return '<tr><th scope="row">'+String(hour.hour).padStart(2,'0')+':00–'+String(hour.hour).padStart(2,'0')+':59</th>'+cells+'<td class="energy-curve-total">'+generationTotal+'</td><td class="energy-curve-shortage">'+fmt(values.shortage_mw,precision)+'</td></tr>';
 }).join('');
 const generatedTotal=sumFor(sourceTotals,generationSources),controls='<div class="energy-curve-table-modes" role="group" aria-label="Hourly table measure"><button type="button" data-en-curve-table-mode="mw" aria-pressed="'+isMw+'">Hourly MW by source</button><button type="button" data-en-curve-table-mode="energy" aria-pressed="'+!isMw+'">Hourly energy by source</button></div>';
 const description=isMw?'Workbook MW readings at the start of each hour · Bangladesh time':'Hourly MWh allocated from half-hour readings'+(hasGenerated&&hasShortage?' and reconciled to published daily totals':' · published daily totals unavailable; showing unscaled readings')+' · Bangladesh time';
 const headers=tableSources.map(source=>'<th scope="col"'+(source.key==='shortage_mw'?' class="energy-curve-shortage"':'')+'>'+esc(source.name)+'</th>').join('');
 const footer=tableSources.map(source=>'<td'+(source.key==='shortage_mw'?' class="energy-curve-shortage"':'')+'>'+fmt(sourceTotals[source.key],1)+'</td>').join('');
 return '<section class="energy-curve-hourly" aria-labelledby="energy-curve-hourly-title"><div class="energy-curve-hourly-heading"><div><h3 id="energy-curve-hourly-title">'+title+'</h3><p>'+description+'</p></div>'+controls+'</div><div class="energy-curve-table-wrap" role="region" aria-label="'+title+'" tabindex="0"><table class="energy-curve-table"><caption>'+title+' in '+hourlyUnit+'. Daily source totals are energy in MWh; shortage reconciles to reported energy not served.</caption><thead><tr><th scope="col">Hour (BST)</th>'+headers+'<th scope="col" class="energy-curve-total">Generation / hour ('+hourlyUnit+')</th><th scope="col" class="energy-curve-shortage">Shortage</th></tr></thead><tbody>'+rowMarkup+'</tbody><tfoot><tr><th scope="row">Daily energy (MWh)</th>'+footer+'<td class="energy-curve-total">'+fmt(generatedTotal,1)+'</td><td class="energy-curve-shortage">'+fmt(sourceTotals.shortage_mw,1)+'</td></tr></tfoot></table></div></section>';
}
function enCurve(){
 const curve=data.en_curve, totals=curve?.totals||{}, rows=curve?.hourly||[];
 if(!rows.length)return '<section class="panel full"><div class="panel-head"><div><h2>Energy Curve data unavailable</h2><p>This archived report does not contain Energy Curve readings.</p></div><span class="tag">ENERGY CURVE</span></div></section>';
 const palette=['#1976b9','#347baf','#5d9bc2','#759398','#4d8e70','#72a984','#b07aa1','#8b72b4','#c48722','#d69a42','#b95442','#cf745c','#597a9d','#7a8da6','#4a9b8a'];
 const generationSeries=(curve.sources||[]).map((source,index)=>{const energyMwh=rows.reduce((sum,row)=>{const value=Number(row[source.key]);return sum+(Number.isFinite(value)?value*0.5:0)},0);return {key:source.key,name:source.key==='shortage_mw'?'Shortage':energyCurveImport(source)?importRouteName(source.name):source.name,color:source.key==='shortage_mw'?'#ed4d4d':palette[index%palette.length],energyMwh,family:source.key==='shortage_mw'?null:energyCurveImport(source)?'imports':'generation',defaultVisible:chartVisibility.get('en-curve:en-curve|'+source.key)!==false}}).sort((a,b)=>b.energyMwh-a.energyMwh).map((source,index)=>({...source,hatch:true,hatchAngle:[0,45,90,135][index%4]}));
 const generationChart=enCurveChartStyle==='area'?stackedAreaChart(rows,generationSeries):chart(rows,generationSeries,{styleSetting:'en-curve',familyLegend:energyCurveLegend});
 const shortageChart=chart(rows,[{key:'shortage_mw',name:'Shortage',color:'#bf5b3c',bar:true}]);
 const gwh=value=>fmt(value==null?null:value/1000,2);
 const chartPanel=(title,subtitle,body,tag)=>'<section class="panel full"><div class="panel-head"><div><h2>'+title+'</h2><p>'+subtitle+'</p></div><span class="tag">'+tag+'</span></div>'+body+'</section>';
 return '<div class="metrics en-curve-metrics">'+metric('Energy generated',gwh(totals.energy_generated_mwh),'GWh','Daily total · '+esc(shortDate(curve.date||data.date)))+metric('Energy not served',gwh(totals.energy_not_served_mwh),'GWh','Reported daily energy shortage')+metric('Total energy requirement',gwh(totals.total_requirement_mwh),'GWh','Generated energy plus energy not served')+'</div>'+chartPanel('Generation by source','Half-hourly generation profile by workbook source, including reported shortage',generationChart+energyCurveHourlyTable(rows,generationSeries,totals,enCurveTableMode),'MW · BST')+'<div id="bpdb-day-cost" data-cost-date="'+esc(data.date)+'">'+(window.BEGDCosts?.dayPanel(data.date,undefined,data)||'')+'</div>'+chartPanel('Reported shortage','Half-hourly power shortage recorded in the workbook',shortageChart,'MW · BST')+'<p class="note">Source: En-Curve sheet · operating date '+esc(shortDate(curve.date||data.date))+'. Source series and daily totals are transcribed from the selected Power Grid workbook.</p>';
}
document.addEventListener('click',event=>{const toggle=event.target.closest?.('[data-en-curve-table-mode]');if(!toggle)return;const mode=toggle.dataset.enCurveTableMode==='mw'?'mw':'energy';if(mode===enCurveTableMode)return;enCurveTableMode=mode;render()});
let briefingDays=null,briefingLoad=null,briefingFailure=false,briefingCostRows=[],briefingCostReady=false,briefingCostLoad=null;
function isOverviewView(){return !location.hash||location.hash==='#overview'}
function loadBriefingCosts(){if(briefingCostReady||briefingCostLoad)return;if(!window.BEGDCosts?.load){briefingCostReady=true;return}briefingCostLoad=window.BEGDCosts.load().then(bundle=>{briefingCostRows=(bundle?.days||[]).filter(row=>!row.calculated)}).catch(()=>{briefingCostRows=[]}).finally(()=>{briefingCostLoad=null;briefingCostReady=true;if(data&&isOverviewView())updateDailyBriefing()})}
function updateDailyBriefing(){const region=$('#daily-grid-briefing');if(!region||!data||!isOverviewView())return;if(!window.BEGDBriefing){region.textContent='Briefing unavailable for this report. The underlying Overview data remains available below.';return}if(briefingDays){loadBriefingCosts();region.outerHTML=window.BEGDBriefing.render(data,briefingDays,previousForecastReport,briefingCostRows);return}if(briefingFailure){region.innerHTML='Briefing unavailable for this report. The underlying Overview data remains available below. <button type="button" data-briefing-retry>Retry</button>';return}if(!briefingLoad){region.textContent='Loading daily briefing…';briefingLoad=fetch('trends-data.json',{cache:'no-store'}).then(response=>{if(!response.ok)throw Error('unavailable');return response.json()}).then(bundle=>{if(!Array.isArray(bundle.days))throw Error('unavailable');briefingDays=bundle.days;briefingFailure=false}).catch(()=>{briefingFailure=true}).finally(()=>{briefingLoad=null;if(data&&isOverviewView())updateDailyBriefing()})}}
function focusBriefingTarget(id,attempt=0){const target=document.getElementById(id);if(target){target.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});target.focus({preventScroll:true});return}if(attempt<100)setTimeout(()=>focusBriefingTarget(id,attempt+1),100)}
document.addEventListener('click',event=>{if(event.target.closest?.('[data-briefing-retry]')){briefingFailure=false;updateDailyBriefing();return}const link=event.target.closest?.('[data-briefing-target]');if(!link)return;event.preventDefault();const target=document.getElementById(link.dataset.briefingTarget);if(target){target.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});target.focus({preventScroll:true});return}if(link.dataset.briefingView){location.hash='#'+link.dataset.briefingView;focusBriefingTarget(link.dataset.briefingTarget)}});
function render(){const scrollX=operatingDateScrollLock?.x??window.scrollX,scrollY=operatingDateScrollLock?.y??window.scrollY;restoreScrollPosition(scrollX,scrollY);ewicChartObserver?.disconnect();plantDetailObserver?.disconnect();if(location.hash==='#fuel'){window.BEGDFuel?.mount();return}if(location.hash==='#organogram'){window.BEGDOrganogram?.mount();return}if(location.hash==='#news'){window.BEGDNews?.mount();return}if(location.hash==='#trends'){window.BEGDTrends?.mount();return}if(!data)return;currentPlantMap=null;chartData.clear();const view=location.hash.slice(1)||'overview';const valid=['overview','plants','regions','imports','realtime','substations','operations','forecast','en-curve'].includes(view)?view:'overview';const live=valid==='realtime';document.querySelectorAll('nav a').forEach(a=>a.classList.toggle('active',a.hash==='#'+valid));$('#title').textContent={overview:'National overview',plants:'Power plants',regions:'Regional data',imports:'Cross-border imports',realtime:'Real time',substations:'Substations',operations:'Operations detail',forecast:'Forecast','en-curve':'Energy Curve'}[valid];$('#subtitle').innerHTML=reportSubtitle(valid,data);if(live)window.BEGDDataStatus?.realtime(currentDayData,currentDayChartUpdatedAt);else window.BEGDDataStatus?.set(valid,[{label:'Workbook snapshot updated',value:data.updated_at||window.BEGD_STATIC_DATA?.generated_at},...(valid==='forecast'?[{label:'ERP data updated',value:currentDayData?.updated_at},{label:'Forecast issued',value:window.BEGDIndependentStudy?.freshness()}]:[])]);$('#report-date-controls').hidden=live;$('#date-status').hidden=live;$('#day-sources').hidden=live||valid==='forecast';document.querySelector('.header-meta .status').textContent=live?'ERP LIVE READINGS':'DAILY OPERATING REPORT';$('#content').innerHTML=(!live&&data.quality_notes?.some(note=>!note.startsWith('L-Curve omitted:'))?'<p class="note" role="note">'+data.quality_notes.filter(note=>!note.startsWith('L-Curve omitted:')).map(esc).join(' ')+'</p>':'')+({overview,plants,regions,imports,realtime:realTime,substations,operations,forecast,'en-curve':enCurve}[valid])();$('#source').textContent=live?'Source: ERP rows dated today in Bangladesh time; see per-panel availability below.':valid==='forecast'?`Source: Power Grid ERP · ${data.report_name||data.source_file} · Forecast date: ${data.forecast?.date||'unavailable'} · Actuals operating date: ${data.date}`:`Source: Power Grid ERP · ${data.report_name||data.source_file} · Operating date: ${data.date}`;setupCharts(valid);if(valid==='imports')setupImportRoutesMap();if(valid==='overview')updateDailyBriefing();if(valid==='operations')setupEWICChartSize();if(valid==='operations')window.BEGDEWICMap?.mount(data.operations?.ewic||[],data.operations?.events||[],highlightEWICMoment);if(valid==='en-curve')window.BEGDCosts?.mountDay(data.date,data);if(live||valid==='forecast')window.BEGDIndependentStudy?.bind(render);if(live)$('#realtime-yesterday')?.addEventListener('change',event=>{realtimeYesterday=event.target.checked;render();$('#realtime-yesterday')?.focus({preventScroll:true})});if(valid==='regions')setupRegionMap();$('#fuel-mix-style')?.addEventListener('change',event=>{fuelMixStyle=event.target.value;render()});if(valid==='plants'){updatePlants();setupPlantMap()}if(valid==='substations'){['substation-search','substation-sort','voltage-class'].forEach(id=>{const control=$('#'+id);control.addEventListener('input',updateSubstations);control.addEventListener('change',updateSubstations)});updateSubstations()}if(valid==='forecast'){['forecast-search','forecast-fuel'].forEach(id=>$('#'+id).addEventListener('input',updateForecast));updateForecast()}}
const renderDashboard=render;
function hideInsightNavigation(){
 const link=document.querySelector('nav a[href="#insight"]');
 if(!link||typeof document.querySelectorAll!=='function')return;
 const links=[...document.querySelectorAll('nav a')].filter(item=>item!==link);
 const count=document.querySelector('.nav-caption span');
 if(count)count.textContent=`01—${String(links.length).padStart(2,'0')}`;
 links.forEach((item,index)=>{const number=item.querySelector?.('span');if(number)number.textContent=String(index+1).padStart(2,'0')});
}
hideInsightNavigation();
function renderInsightView(){
 const scrollX=operatingDateScrollLock?.x??window.scrollX,scrollY=operatingDateScrollLock?.y??window.scrollY;
 restoreScrollPosition(scrollX,scrollY);ewicChartObserver?.disconnect();plantDetailObserver?.disconnect();currentPlantMap=null;chartData.clear();
 document.querySelectorAll('nav a').forEach(link=>link.classList.toggle('active',link.hash==='#insight'));
 $('#title').textContent='Insight';$('#subtitle').innerHTML=reportSubtitle('insight',data);
 window.BEGDDataStatus?.set('insight',[{label:'Workbook snapshot updated',value:data.updated_at||window.BEGD_STATIC_DATA?.generated_at}]);
 $('#report-date-controls').hidden=false;$('#date-status').hidden=false;$('#day-sources').hidden=true;
 document.querySelector('.header-meta .status').textContent='DAILY OPERATING REPORT';
 $('#content').innerHTML=window.BEGDInsight?.markup(data)||'<p class="empty">The Insight view is unavailable.</p>';
 $('#source').textContent=`Source: Power Grid ERP · ${data.report_name||data.source_file} · Operating date: ${data.date}`;
 window.BEGDInsight?.mount(data);
}
function renderPublicationTiming() {
 ewicChartObserver?.disconnect();plantDetailObserver?.disconnect();currentPlantMap=null;chartData.clear();
 document.querySelectorAll('nav a.active').forEach(link=>link.classList.remove('active'));
 $('#title').textContent='Source publication timing';
 $('#subtitle').textContent='First observations from the Power Grid ERP real-time feeds and daily workbook archive.';
 $('#data-updated').textContent='Upstream posting timestamps are unavailable. Observations use the dashboard collector’s clock.';
 $('#data-updated').tabIndex=-1;
 $('#report-date-controls').hidden=true;$('#date-status').hidden=true;$('#day-sources').hidden=true;$('#error').hidden=true;
 document.querySelector('.header-meta .status').textContent='SOURCE TIMING';
 $('#source').textContent='Source: Power Grid ERP';
 window.BEGDPublicationTiming?.mount($('#content'));
}
render=function(){
 if(location.hash==='#publication-timing'){renderPublicationTiming();return}
 if(data&&location.hash==='#insight'){renderInsightView();return}
 renderDashboard();
};
document.addEventListener('change',event=>{
 const category=event.target.closest?.('[data-daily-event-category]');
 if(category){filterDailyEvents(category);return}
 const control=event.target.closest?.('[data-regional-snapshot-style]');if(!control)return;
 regionalSnapshotStyle=control.value;
 const chart=document.querySelector('.regional-snapshot-chart-wrap');
 if(chart){chart.outerHTML=regionalSnapshotChart();setupRegionalSnapshotTooltips();}
});
document.addEventListener('click',event=>{
 const sortButton=event.target.closest?.('[data-forecast-sort]');
 if(sortButton){
  const key=sortButton.dataset.forecastSort;
  forecastSort={key,direction:forecastSort.key===key?(forecastSort.direction==='asc'?'desc':'asc'):(key.endsWith('_mw')?'desc':'asc')};
  updateForecast();return;
 }
 const option=event.target.closest?.('[data-regional-fuel]');if(!option)return;
 selectedRegionalFuel=option.dataset.regionalFuel;
 const explorer=option.closest('.regional-fuel-explorer');if(!explorer)return;
 explorer.querySelectorAll('[data-regional-fuel]').forEach(button=>button.setAttribute('aria-pressed',String(button===option)));
 const caption=explorer.querySelector('[data-regional-fuel-selected]');if(caption)caption.textContent=selectedRegionalFuel+' · generation by region, highest to lowest';
 const chart=explorer.querySelector('[data-regional-fuel-chart]');if(chart)chart.innerHTML=regionalFuelBarChart(selectedRegionalFuel);
});
async function load(reportId,resolvedReport=null){const id=++request;try{let next=resolvedReport;if(!next){const r=await fetch(`/api/report?id=${encodeURIComponent(reportId)}`,{cache:'no-store'});if(!r.ok){const body=await r.json().catch(()=>({}));throw Error(body.error||'Report could not be loaded')}next=await r.json();}if(id!==request)return false;if(data&&data.report_id!==next.report_id){for(const day of ['yesterday','tomorrow','highest']){comparisonRequests[day]++;comparisonData[day]=null;$(`#${day}-status`).textContent=$(`#source-${day}`).checked?'Loading…':'Off'}}data=next;$('#report-date').value=data.date;previousForecastReport=null;$('#error').hidden=true;render();previousForecastPromise=loadPreviousForecast();for(const day of ['yesterday','tomorrow','highest'])if($(`#source-${day}`).checked&&$(`#${day}-status`).textContent==='Waiting for report')loadComparison(day);return true}catch(e){if(id!==request)return false;$('#error').hidden=['#news','#fuel','#organogram','#publication-timing'].includes(location.hash);$('#error').textContent=e.message;if(!['#trends','#news','#fuel','#organogram','#publication-timing'].includes(location.hash))$('#content').innerHTML='';return false}}
async function loadPreviousForecast(){
 const id=++previousForecastRequest,reportId=data?.report_id;
 previousForecastReport=null;
 if(!data||!reportId)return;
 try{
  const response=await fetch(`/api/neighbor?id=${encodeURIComponent(reportId)}&offset=-1`,{cache:'no-store'});
  if(!response.ok)return;
  const report=await response.json();
  if(id!==previousForecastRequest||!data||data.report_id!==reportId)return;
  if(report.forecast?.date===data.date)previousForecastReport=report;
  render();
 }catch(error){if(id===previousForecastRequest&&data?.report_id===reportId){previousForecastReport=null;render()}}
}
async function loadComparison(day){
 const checkbox=$(`#source-${day}`),status=$(`#${day}-status`),id=++comparisonRequests[day];
 if(!checkbox.checked){comparisonData[day]=null;delete pinnedComparisons[day];status.textContent='Off';if(data)render();window.BEGDView?.commit();return}
 if(pinnedComparisons[day]==='unavailable'){status.textContent='Unavailable when this link was saved';if(data)render();return}
 if(!data){status.textContent='Waiting for report';return}
 const reportId=data.report_id;status.textContent='Loading…';
 try{const url=pinnedComparisons[day]?'/api/report?date='+encodeURIComponent(pinnedComparisons[day]):day==='highest'?'/api/highest-generation':`/api/neighbor?id=${encodeURIComponent(reportId)}&offset=${day==='yesterday'?-1:1}`;const response=await fetch(url,{cache:'no-store'});if(!response.ok){const body=await response.json().catch(()=>({}));throw Error(body.error||'No report found')};const report=await response.json();if(id!==comparisonRequests[day]||!data||data.report_id!==reportId)return;if(pinnedComparisons[day]&&report.date!==pinnedComparisons[day])throw Error('Operating date mismatch');if(customComparisons.has(report.date)||Object.entries(comparisonData).some(([key,other])=>key!==day&&other?.date===report.date)){checkbox.checked=false;delete pinnedComparisons[day];status.textContent='Already compared · operating '+report.date;render();window.BEGDView?.commit();return;}comparisonData[day]=report;pinnedComparisons[day]=report.date;const maximum=report.maximum_generation;status.textContent=day==='highest'&&maximum?`Loaded · operating ${report.date} · published ${report.published_date||'unavailable'} · ${fmt(maximum.generation_mw)} MW at ${maximum.time} BST`:`Loaded · operating ${report.date} · published ${report.published_date||'unavailable'}`;render();window.BEGDView?.commit()}
 catch(error){if(id!==comparisonRequests[day]||!data||data.report_id!==reportId)return;comparisonData[day]=null;status.textContent='Unavailable'+(pinnedComparisons[day]?' · operating '+pinnedComparisons[day]:'');render();window.BEGDView?.commit()}
}
async function loadCurrentDay(){
 const id=++currentDayRequest;
 try{const response=await fetch('/api/current-day',{cache:'no-store'});if(!response.ok){const body=await response.json().catch(()=>({}));throw Error(body.error||'Live readings unavailable')}const next=await response.json();if(id!==currentDayRequest)return;if(!currentDayData||next.updated_at!==currentDayData.updated_at)currentDayChartUpdatedAt=new Date().toISOString();currentDayData=next;currentDayError=null;if(data&&['#realtime','#forecast'].includes(location.hash))render()}
 catch(error){if(id!==currentDayRequest)return;if(currentDayData)currentDayData={...currentDayData,snapshot_refresh_failed:true};currentDayError=error;if(data&&['#realtime','#forecast'].includes(location.hash))render()}
}
loadCurrentDay();window.setInterval(loadCurrentDay,180000);
$('#source-yesterday').addEventListener('change',()=>loadComparison('yesterday'));$('#source-tomorrow').addEventListener('change',()=>loadComparison('tomorrow'));
$('#source-highest').addEventListener('change',()=>loadComparison('highest'));
function reportDayNavigationTarget(offset){
 if(!data?.date||![-1,1].includes(offset))return null;
 const dates=Object.keys(window.BEGD_STATIC_DATA?.reports_by_operating_date||{}).sort();
 if(dates.length){const index=dates.indexOf(data.date);return index<0?null:dates[index+offset]||null;}
 // The local ERP server has no complete operating-date index. Ask for the exact adjacent day.
 const target=new Date(data.date+'T00:00:00Z');target.setUTCDate(target.getUTCDate()+offset);
 return target.toISOString().slice(0,10);
}
function updateReportDayNavigation(){
 const busy=$('#report-date-controls').getAttribute('aria-busy')==='true';
 $('#previous-report').disabled=busy||!reportDayNavigationTarget(-1);
 $('#next-report').disabled=busy||!reportDayNavigationTarget(1);
 $('#load-report').disabled=busy;
 $('#latest-report').disabled=busy;
}
function setReportPickerBusy(busy){
 $('#report-date-controls').setAttribute('aria-busy',String(busy));updateReportDayNavigation();
}
function selectedReportStatus(){return data?'Loaded · operating '+data.date+' · published '+(data.published_date||'unavailable'):'No archived report loaded.';}
document.addEventListener('pointerdown',event=>{pendingOperatingDateScroll=event.target.closest?.('#previous-report,#next-report,#report-date,#load-report,#latest-report')?{x:window.scrollX,y:window.scrollY}:null},true);
async function selectOperatingDate(date,preservedScroll=null){
 const status=$('#date-status');
 if(!window.BEGDViewCodec.validDate(date)){status.textContent='Choose a valid operating date (Bangladesh time).';return false;}
 const clickScroll=pendingOperatingDateScroll;pendingOperatingDateScroll=null;
 const scrollX=preservedScroll?.x??clickScroll?.x??window.scrollX,scrollY=preservedScroll?.y??clickScroll?.y??window.scrollY;
 const scrollLock={x:scrollX,y:scrollY};operatingDateScrollLock=scrollLock;
 const token=++operatingDateRequest;
 request++;setReportPickerBusy(true);status.textContent='Loading operating date '+date+'…';
 try{
  const report=await reportForOperatingDate(date);if(token!==operatingDateRequest)return false;
  const loaded=await load(String(report.report_id),report);if(token!==operatingDateRequest)return false;
  if(!loaded)throw Error('The report for operating date '+date+' could not be loaded.');
  await previousForecastPromise;if(token!==operatingDateRequest)return false;
  for(const day of ['yesterday','tomorrow'])delete pinnedComparisons[day];
  await Promise.all(['yesterday','tomorrow','highest'].filter(day=>$('#source-'+day).checked).map(loadComparison));
  if(token!==operatingDateRequest)return false;
  status.textContent=selectedReportStatus();
  window.BEGDView?.commit();return true;
 }catch(error){
  if(token!==operatingDateRequest)return false;
  $('#report-date').value=data?.date||'';
  status.textContent=error.message+(data?' Still showing operating date '+data.date+'.':'');
  return false;
 }finally{if(token===operatingDateRequest){setReportPickerBusy(false);if(operatingDateScrollLock===scrollLock){operatingDateScrollLock=null;restoreScrollPosition(scrollX,scrollY);}}}
}
async function selectLatestReport(){
 const clickScroll=pendingOperatingDateScroll;pendingOperatingDateScroll=null;
 const scrollX=clickScroll?.x??window.scrollX,scrollY=clickScroll?.y??window.scrollY;
 const scrollLock={x:scrollX,y:scrollY};operatingDateScrollLock=scrollLock;
 const token=++operatingDateRequest;
 request++;setReportPickerBusy(true);$('#date-status').textContent='Loading latest published report…';
 try{
  const response=await fetch('/api/reports',{cache:'no-store'});
  if(!response.ok)throw Error('Power Grid report dates could not be loaded');
  const archive=await response.json();
  const latest=(archive.reports||[]).slice().sort((a,b)=>b.published_date.localeCompare(a.published_date)||Number(b.id)-Number(a.id))[0];
  if(!latest)throw Error('No archived reports are available.');
  const responseReport=await fetch('/api/report?id='+encodeURIComponent(latest.id),{cache:'no-store'});
  if(!responseReport.ok)throw Error('The latest report could not be loaded.');
  const report=await responseReport.json();
  if(token!==operatingDateRequest)return false;
  // Reuse exact-date loading so comparisons, the picker and URL stay in sync.
  return await selectOperatingDate(report.date,{x:scrollX,y:scrollY});
 }catch(error){
  if(token===operatingDateRequest)$('#date-status').textContent=error.message+(data?' Still showing operating date '+data.date+'.':'');
  return false;
 }finally{if(token===operatingDateRequest){setReportPickerBusy(false);restoreScrollPosition(scrollX,scrollY);}}
}
$('#latest-report').addEventListener('click',selectLatestReport);
function navigateReportDay(offset){const date=reportDayNavigationTarget(offset);if(date)selectOperatingDate(date);}
$('#load-report').addEventListener('click',()=>selectOperatingDate($('#report-date').value));
$('#report-date').addEventListener('keydown',event=>{if(event.key==='Enter'&&!$('#load-report').disabled){pendingOperatingDateScroll={x:window.scrollX,y:window.scrollY};event.preventDefault();selectOperatingDate(event.target.value)}});
$('#previous-report').addEventListener('click',()=>navigateReportDay(-1));
$('#next-report').addEventListener('click',()=>navigateReportDay(1));
window.addEventListener('hashchange',()=>{operatingDateScrollLock=null;render()});
document.querySelector('nav[aria-label="Dashboard views"]').addEventListener('click',event=>{if(event.target.closest('a[href^="#"]'))window.scrollTo(0,0)});
async function refreshDateList(){
 try{
  const response=await fetch('/api/reports',{cache:'no-store'});
  if(!response.ok)throw Error('Power Grid report dates could not be loaded');
  const archive=await response.json(),reports=archive.reports||[];
  if(!data&&reports.length){
   const latest=reports.slice().sort((a,b)=>b.published_date.localeCompare(a.published_date)||Number(b.id)-Number(a.id))[0];
   await load(String(latest.id));
  }
  if(!window.BEGDView?.started){setReportPickerBusy(false);await window.BEGDView?.start();}
  if(data&&archive.complete&&!archive.error)$('#date-status').textContent=selectedReportStatus();
  if(archive.error)$('#date-status').textContent=archive.error;
  else if(!reports.length)$('#date-status').textContent='No archived reports are available.';
  else if(!archive.complete)$('#date-status').textContent=`Loading report dates · ${fmt(archive.pages_loaded)} of ${fmt(archive.page_count)} pages`;
  if(!archive.complete&&!archive.error)window.setTimeout(refreshDateList,2500);
 }catch(error){if(!['#news','#fuel','#organogram','#publication-timing'].includes(location.hash)){$('#error').hidden=false;$('#error').textContent=error.message;}$('#date-status').textContent='Report archive unavailable';setReportPickerBusy(false);}
}
if(window.location?.hash==='#publication-timing')render();
refreshDateList();
