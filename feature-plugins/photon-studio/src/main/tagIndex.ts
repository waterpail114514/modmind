import { Byte, Float, Int, Short, encode, type Tag } from 'ftbq-nbt'
import { maxPhotonProjectBytes, type NativeField, type TagPath } from '../../../../src/shared/photonProject'

// Keep byte ranges into the original file. Re-encoding a whole project through JS
// would alter unrelated tags, e.g. the element type of an empty list, NaN or a Java string.
const names = ['end','byte','short','int','long','float','double','byteArray','string','list','compound','intArray','longArray']
const sizes = [0,1,2,4,8,4,8]
const arrayItem: Record<number,number> = {7:1,11:3,12:4}
export type Node = { key: string | number; type: number; start: number; end: number; count: number; children?: Node[] }
export type Replacement = {start: number; end: number; bytes: Buffer}

function javaText(bytes: Buffer) {
  // Java DataInput uses modified UTF-8. Supplementary characters are encoded
  // as two surrogate triples. Preserve conventional UTF-8 from other editors too.
  const raw = bytes.toString('latin1').replace(/\xc0\x80/g, '\0')
  const chunks = raw.split(/(\xed[\xa0-\xbf][\x80-\xbf])/g)
  return chunks.map((s,i) => i%2 ? String.fromCharCode(0xd000 | ((s.charCodeAt(1)&63)<<6) | (s.charCodeAt(2)&63)) : Buffer.from(s,'latin1').toString('utf8')).join('')
}
function stringPayload(text: string) {
  if (text.length > 65535) throw new Error('文本超过 NBT 长度上限')
  const bytes:number[] = []
  for (let i=0;i<text.length;i++) {
    const c=text.charCodeAt(i)
    if (c>0 && c<128) bytes.push(c)
    else if (c<2048) bytes.push(192|(c>>6),128|(c&63))
    else bytes.push(224|(c>>12),128|((c>>6)&63),128|(c&63))
  }
  if (bytes.length>65535) throw new Error('文本超过 NBT 长度上限')
  const length=Buffer.alloc(2); length.writeUInt16BE(bytes.length)
  return Buffer.concat([length,Buffer.from(bytes)])
}
export class TagIndex {
  readonly root: Node
  constructor(readonly bytes: Buffer) {
    if (!bytes.length || bytes.length>maxPhotonProjectBytes || bytes[0]!==10) throw new Error('请选择未压缩的 Photon .fxproj 工程文件（最多 4 MiB）')
    let pos=1, nodes=0
    function take(n:number) {
      const start=pos; pos+=n
      if (n<0 || pos>bytes.length) throw new Error('NBT 数据不完整')
      return start
    }
    function name() {
      const length=bytes.readUInt16BE(take(2))
      const start=take(length)
      return javaText(bytes.subarray(start,pos))
    }
    function parse(key: string|number,type:number,depth:number): Node {
      if (++nodes>150000 || depth>64) throw new Error('NBT 对象数或嵌套层数超出支持范围')
      const node:Node={key,type,start:pos,end:0,count:0}
      if (type>0 && type<=6) take(sizes[type])
      else if (type===8) take(bytes.readUInt16BE(take(2)))
      else if (arrayItem[type]) {
        node.count=bytes.readInt32BE(take(4))
        take(node.count*sizes[arrayItem[type]])
      } else if (type===9) {
        const item=bytes[take(1)], length=bytes.readInt32BE(take(4))
        if (length<0 || length>150000-nodes || item>12 || (item===0 && length)) throw new Error('NBT 列表无效或过大')
        node.children=[]; node.count=length
        for (let i=0;i<length;i++) node.children.push(parse(i,item,depth+1))
      } else if (type===10) {
        node.children=[]
        const keys=new Set<string>()
        for (let item=bytes[take(1)];item;item=bytes[take(1)]) {
          const k=name()
          if (keys.has(k)) throw new Error('NBT 中存在重复字段')
          keys.add(k); node.children.push(parse(k,item,depth+1))
        }
        node.count=node.children.length
      } else throw new Error('未知 NBT 类型')
      node.end=pos
      return node
    }
    this.root=parse(name(),10,0)
    if (pos!==bytes.length) throw new Error('工程包含意外的尾部数据')
  }
  child(node:Node|undefined,key:string|number):Node|undefined {
    if (!node) return
    if (node.type===10) return node.children?.find(n=>n.key===key)
    if (typeof key!=='number' || !Number.isInteger(key) || key<0 || key>=node.count) return
    if (node.type===9) return node.children?.[key]
    const type=arrayItem[node.type]
    if (type) {
      const start=node.start+4+sizes[type]*key
      return {key,type,start,end:start+sizes[type],count:0}
    }
  }
  at(path: TagPath) {
    let node: Node|undefined=this.root
    for (const part of path) node=this.child(node,part)
    return node
  }
  value(node:Node|undefined): string|number|undefined {
    if (!node) return
    const p=node.start,b=this.bytes
    switch (node.type) {
      case 1:return b.readInt8(p)
      case 2:return b.readInt16BE(p)
      case 3:return b.readInt32BE(p)
      case 4:return b.readBigInt64BE(p).toString()
      case 5:return b.readFloatBE(p)
      case 6:return b.readDoubleBE(p)
      case 8:return javaText(b.subarray(p+2,node.end))
    }
  }
  field(node:Node):NativeField {
    const value=this.value(node)
    return value===undefined ? {key:node.key,type:names[node.type],count:node.count,editable:false} :
      {key:node.key,type:names[node.type],value:typeof value==='number' && !Number.isFinite(value)?String(value):value,editable:true}
  }
  replace(node:Node,value:unknown): Replacement {
    const bad=()=>{throw new Error('字段值与 NBT 类型或数值范围不符')}
    let tag:Tag
    if (node.type===8 && typeof value==='string') return {start:node.start,end:node.end,bytes:stringPayload(value)}
    if (node.type===4 && typeof value==='string' && /^-?\d{1,19}$/.test(value)) {
      tag=BigInt(value); if(BigInt.asIntN(64,tag)!==tag) bad()
    } else {
      if (typeof value!=='number' || !Number.isFinite(value)) return bad()
      if(node.type>=1 && node.type<=3) {
        const bound=2**(sizes[node.type]*8-1)
        if(!Number.isInteger(value) || value < -bound || value >= bound) bad()
      }
      switch(node.type) {
        case 1:tag=new Byte(value);break
        case 2:tag=new Short(value);break
        case 3:tag=new Int(value);break
        case 5:if(!Number.isFinite(Math.fround(value))) bad();tag=new Float(value);break
        case 6:tag=value;break
        default:return bad()
      }
    }
    return {start:node.start,end:node.end,bytes:encode(null,tag).subarray(1)}
  }
  append(list:Node,tag:Tag):Replacement[] {
    const raw=encodeProjectTag('',tag)
    return this.appendPayload(list,raw[0],raw.subarray(3))
  }
  appendPayload(list:Node,type:number,payload:Buffer):Replacement[] {
    if(list.type!==9 || (list.count && this.bytes[list.start]!==type)) throw new Error('NBT 列表类型不符')
    const header=Buffer.alloc(5);header[0]=type;header.writeInt32BE(list.count+1,1)
    return [{start:list.start,end:list.start+5,bytes:header},{start:list.end,end:list.end,bytes:payload}]
  }
  remove(list:Node,child:Node):Replacement[] {
    if(list.type!==9 || !list.children?.includes(child)) throw new Error('请选择列表中的对象或片段')
    const length=Buffer.alloc(4);length.writeInt32BE(list.count-1)
    return [{start:list.start+1,end:list.start+5,bytes:length},{start:child.start,end:child.end,bytes:Buffer.alloc(0)}]
  }
  apply(edits:Replacement[]) {
    const parts:Buffer[]=[];let pos=0
    for(const edit of edits.sort((a,b)=>a.start-b.start)) {
      if(edit.start<pos) throw new Error('同一批修改包含重复字段')
      parts.push(this.bytes.subarray(pos,edit.start),edit.bytes);pos=edit.end
    }
    return Buffer.concat([...parts,this.bytes.subarray(pos)])
  }
}

// ftbq-nbt writes standard UTF-8. Normalize new string payloads to Java's
// modified UTF-8 before attaching generated structures to an original document.
export function encodeProjectTag(key:string,tag:Tag) {
  const index=new TagIndex(encode('',{value:tag})), edits:Replacement[]=[]
  function visit(node:Node) {
    if(node.type===8) {
      const value=String(index.value(node))
      if(/[\u0000\ud800-\udfff]/.test(value)) edits.push(index.replace(node,value))
    }
    node.children?.forEach(visit)
  }
  const node=index.at(['value'])!
  visit(node)
  const wrapper=edits.length?index.apply(edits):index.bytes
  return Buffer.concat([Buffer.from([node.type]),stringPayload(key),wrapper.subarray(node.start,-1)])
}
