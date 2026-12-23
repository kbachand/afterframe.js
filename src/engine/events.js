let serial=0;
export class EventDispatcher {
  constructor() { this.id=++serial; this.uuid='af-'+this.id; }
  addEventListener(type,listener){ ((this.listeners??={})[type]??=new Set()).add(listener); }
  removeEventListener(type,listener){ this.listeners?.[type]?.delete(listener); }
  hasEventListener(type,listener){return this.listeners?.[type]?.has(listener)??false;}
  dispatchEvent(event){const set=this.listeners?.[event.type]; if(!set?.size)return;
    event.target=this;for(const fn of [...set])fn.call(this,event);event.target=null;}
}
