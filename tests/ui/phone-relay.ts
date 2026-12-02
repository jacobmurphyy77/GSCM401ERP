import type { Page, WebSocketRoute } from '@playwright/test';
type Frame={topic:string;event:string;payload:Record<string,unknown>;ref:string|null;join_ref?:string|null};
/** Isolated Phoenix/Broadcast wire fixture. It relays opaque ciphertext and never calls Supabase. */
export function phoneRelay() {
  const clients=new Set<{socket:WebSocketRoute;page:Page;v2:boolean;joins:Map<string,string|null|undefined>;changes:Map<string,{id:number;table:string}[]>}>(),dropped=new Set<Page>();
  return {
    dropTo(page:Page,drop:boolean){if(drop)dropped.add(page);else dropped.delete(page);},
    emitChange(table:string){let delivered=0;for(const client of clients)for(const [topic,changes]of client.changes){const ids=changes.filter(change=>change.table===table).map(change=>change.id);if(!ids.length)continue;const payload={ids,data:{schema:'public',table,type:'INSERT',commit_timestamp:new Date().toISOString(),columns:[],record:{},old_record:{},errors:null}};client.socket.send(JSON.stringify(client.v2?[client.joins.get(topic)??null,null,topic,'postgres_changes',payload]:{topic,event:'postgres_changes',payload,ref:null,join_ref:client.joins.get(topic)}));delivered++;}return delivered;},
    async attach(page:Page){
      await page.routeWebSocket(/supabase\.co.*realtime\/v1\/websocket/,socket=>{
        const client={socket,page,v2:false,joins:new Map<string,string|null|undefined>(),changes:new Map<string,{id:number;table:string}[]>()};clients.add(client);
        socket.onClose(()=>clients.delete(client));
        socket.onMessage(raw=>{
          let m:Frame;
          if(typeof raw!=='string'&&raw[0]===3){
            client.v2=true;let offset=7;
            const read=(length:number)=>{const value=raw.subarray(offset,offset+length).toString();offset+=length;return value};
            const join=read(raw[1]),ref=read(raw[2]),topic=read(raw[3]),event=read(raw[4]);read(raw[5]);
            m={topic,event:'broadcast',ref,join_ref:join,payload:{type:'broadcast',event,payload:JSON.parse(raw.subarray(offset).toString())}};
          }else{
            const value=JSON.parse(String(raw));client.v2=Array.isArray(value);
            m=client.v2?{join_ref:value[0],ref:value[1],topic:value[2],event:value[3],payload:value[4]}:value;
          }
          const wire=(frame:Frame,v2:boolean)=>JSON.stringify(v2?[frame.join_ref??null,frame.ref,frame.topic,frame.event,frame.payload]:frame);
          const reply=(response:Record<string,unknown>={})=>socket.send(wire({topic:m.topic,event:'phx_reply',payload:{status:'ok',response},ref:m.ref,join_ref:m.join_ref},client.v2));
          if(m.event==='phx_join'){
            client.joins.set(m.topic,m.join_ref);
            const config=m.payload.config as {postgres_changes?:Record<string,unknown>[]} | undefined;
            client.changes.set(m.topic,(config?.postgres_changes??[]).map((change,index)=>({id:index+1,table:String(change.table)})));
            reply({postgres_changes:(config?.postgres_changes??[]).map((change,index)=>({...change,id:index+1}))});return;
          }
          if(m.event==='phx_leave'){client.joins.delete(m.topic);client.changes.delete(m.topic);reply();return;}
          if(m.event==='heartbeat'){reply();return;}
          if(m.event==='broadcast'){
            for(const receiver of clients)if(receiver!==client&&receiver.joins.has(m.topic)&&!dropped.has(receiver.page)){
              try{receiver.socket.send(wire({topic:m.topic,event:'broadcast',payload:m.payload,ref:null,join_ref:receiver.joins.get(m.topic)},receiver.v2));}catch{/* A closed test page has no recipient. */}
            }
            reply();
          }
        });
      });
    },
  };
}
