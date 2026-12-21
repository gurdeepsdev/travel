import {processModerationEffects} from '../modules/moderation/dashboard/effects.js';
import {disconnectUserSockets} from './realtime-server.js';
import {enqueueVideoStorageSync} from '../modules/media/video-processing.queue.js';
import logger from '../core/logger/logger.js';
let timer,processing=false;
export function startModerationWorker(){
  if(timer)return;
  timer=setInterval(async()=>{
    if(processing)return;processing=true;
    try{await processModerationEffects({disconnect:disconnectUserSockets,syncStorage:enqueueVideoStorageSync});}
    catch(error){logger.error({code:error.code??'MODERATION_EFFECT_FAILED'},'Moderation effect processing failed; pending work will retry.');}
    finally{processing=false;}
  },1000);timer.unref();
}
export function stopModerationWorker(){clearInterval(timer);timer=null;}
