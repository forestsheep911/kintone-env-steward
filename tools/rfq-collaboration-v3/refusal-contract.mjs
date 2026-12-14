import { canonical,requireBusiness } from '../source-business/pure.mjs';
import { assessCreate,refusalResult as originalResult } from '../rfq-entry/refusal-contract.mjs';
import { operationKey,payloadFor } from './contract.mjs';
export function classifyRefusal(command,before){
  if(command.payload.action==='rfq.create'){
    try{const result=assessCreate(command);return {...result,purpose:'create-input-refusal'};}catch(e){if(e.code==='no-supported-input-issue')return null;throw e;}
  }
  if(command.payload.action==='quote.amend'){
    const q=before.roles.quote.find(q=>q.record.record_key===command.payload.quote_key)?.record,v=command.payload.quote_version;
    if(q&&/^[1-9][0-9]{0,8}$/.test(v)&&BigInt(v)>=2n&&BigInt(v)<BigInt(q.quote_version)){
      const clone=structuredClone(command);clone.payload.quote_version=q.quote_version;
      return {purpose:'stale-amendment-refusal',issues:[{code:'stale_quote_version',row:0}],clone};
    }
  }
  return null;
}
export function refusalResult(scope,command,issue){
  if(issue.code!=='stale_quote_version')return {...originalResult(scope,command,issue),result_operation_key:operationKey(scope,command.app_id,command.record_id)};
  return {result_status:'报价已更新，请重新选择当前版本后提交更正',result_operation_key:operationKey(scope,command.app_id,command.record_id),result_rfq_key:'',result_quote_key:'',result_link:'rfq-amendment-refusal/0.3:stale-version'};
}
