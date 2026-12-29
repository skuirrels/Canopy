// Sandboxed, stateless protection and check-run contract. The local Git
// fixture supplies current settings for each read, without filesystem access.
const http = require('http');
http.createServer((req,res)=>{
 const answer=(code,value)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(value));};
 if (!req.headers['x-fixture']) return answer(400,{message:'Supply the local fixture settings'});
 const f=JSON.parse(req.headers['x-fixture']);
 const root='/repos/'+f.repository, path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
  if (path===root+'/branches/'+f.target+'/protection' && req.method==='GET') return answer(f.mode==='protectionMissing'?404:200,{required_status_checks:{strict:f.mode!=='loose',checks:[{context:f.checkName,app_id:f.appId}]},enforce_admins:{enabled:f.mode!=='adminBypass'},required_pull_request_reviews:{bypass_pull_request_allowances:{users:[],teams:[],apps:[]}},required_linear_history:{enabled:false}});
  if (path.startsWith(root+'/commits/') && path.endsWith('/check-runs') && req.method==='GET') {
   const sha=path.slice((root+'/commits/').length,-'/check-runs'.length), rows=f.mode==='missingCheck'?[]:[{id:1,name:f.checkName,app:{id:f.mode==='wrongApp'?f.appId+1:f.appId},head_sha:sha,status:'completed',conclusion:f.mode==='failedCheck'?'failure':'success'}];
   if(f.mode==='ambiguous'&&rows.length)rows.push({...rows[0],id:2});
   return answer(200,{total_count:f.mode==='truncated'?rows.length+1:rows.length,check_runs:rows});
  }
 return answer(501,{message:'Outside the consumed checks contract'});
}).listen(process.env.PORT);
