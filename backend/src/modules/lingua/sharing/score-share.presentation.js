import sharp from 'sharp';
import {shareError} from './score-share.repository.js';
const escape=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const label=(value,max)=>[...String(value).replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim()].slice(0,max).join('');
export function shareOrigin(){
  try{
    const url=new URL(process.env.LINGUA_SCORE_SHARE_ORIGIN||'https://apitest.artictern.com');
    const local=['development','test'].includes(process.env.NODE_ENV)&&['localhost','127.0.0.1','[::1]'].includes(url.hostname);
    if((url.protocol!=='https:'&&!(local&&url.protocol==='http:'))||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error();
    return url.origin;
  }catch{throw shareError(503,'NOT_CONFIGURED','Score share origin is not configured correctly.');}
}
export function presentShare(share){
  const url=`${shareOrigin()}/api/v1/lingua/score-shares/${share.token}`;
  return {url,cardUrl:url+'/card.png',text:`I scored ${share.score.correctCount}/${share.score.questionCount} (${share.score.percentage}%) in Local Lingo — ${label(share.languageName,100)}: ${label(share.lessonTitle,150)}.\n${url}`,
    languageName:share.languageName,lessonTitle:share.lessonTitle,score:share.score,expiresAt:share.expiresAt,
    card:{mimeType:'image/png',fileName:'artictern-local-lingo-score.png',width:1200,height:630}};
}
export function shareHTML(share){
  const data=presentShare(share),title=`Local Lingo: ${data.score.percentage}%`,description=`${data.languageName} — ${data.lessonTitle}: ${data.score.correctCount}/${data.score.questionCount}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><title>${escape(title)}</title><meta name="description" content="${escape(description)}"><meta property="og:type" content="website"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${escape(data.url)}"><meta property="og:image" content="${escape(data.cardUrl)}"><meta property="og:image:type" content="image/png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image"></head><body><main><h1>${escape(title)}</h1><p>${escape(description)}</p><img width="1200" height="630" style="max-width:100%;height:auto" src="${escape(data.cardUrl)}" alt="Local Lingo score card"><p><a href="${escape(data.cardUrl)}" download="${data.card.fileName}">Download score card</a></p></main></body></html>`;
}
export function cardSVG(share){
  const {score}=share;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#101b2e"/><rect x="40" y="40" width="1120" height="550" rx="32" fill="#19314a"/><g font-family="DejaVu Sans,sans-serif" fill="#ffffff"><text x="84" y="114" font-size="28" letter-spacing="5">ARTICTERN • LOCAL LINGO</text><text x="84" y="210" font-size="42">${escape(label(share.languageName,36))}</text><text x="84" y="267" font-size="28" fill="#c3d4e5">${escape(label(share.lessonTitle,48))}</text><text x="84" y="435" font-size="132" font-weight="bold" fill="#70efd0">${escape(score.percentage)}%</text><text x="88" y="503" font-size="30">${score.correctCount} / ${score.questionCount} correct answers</text><text x="88" y="550" font-size="21" fill="#c3d4e5">Practice. Explore. Speak local.</text></g></svg>`;
}
export async function renderCard(share){return sharp(Buffer.from(cardSVG(share)),{limitInputPixels:1200*630}).png().toBuffer();}
