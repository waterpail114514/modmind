import { segments, type Point } from '../../../../src/shared/photonTrail'
import type { PhotonPreset } from '../../../../src/shared/photonProject'
import type { BeamSegment } from './photon'

interface Layer { name:string; color:string; duration:number; beams:BeamSegment[] }

function ring(radius:number, y:number, count:number, width:number, delay:number, sweep:number):BeamSegment[] {
  function vertex(i:number):Point {
    const angle=2*Math.PI*(i%count)/count
    return [radius*Math.cos(angle),y,radius*Math.sin(angle)]
  }
  return Array.from({length:count},(_,i)=>({start:vertex(i),end:vertex(i+1),width,delay:delay+Math.floor(sweep*i/count)}))
}

export function presetLayers(id:PhotonPreset):Layer[] {
  if(id==='crescent-trail') {
    const points:Point[]=[[-1.6,.48,-.6],[-1.1,1.2,-.38],[-.18,1.53,.05],[.84,1.27,.46],[1.53,.66,.68]]
    const arc=segments({points,startWidth:.035,endWidth:.20,color:'#886ee6',duration:9,persistence:5})
    return [
      {name:'弧面',color:'#886ee6',duration:6,beams:arc},
      {name:'亮边',color:'#c6f8ff',duration:4,beams:arc.map(b=>{
        const edge=([x,y,z]:Point):Point=>[x,y+.038,z+.025]
        return {...b,start:edge(b.start),end:edge(b.end),width:b.width*.28}
      })},
    ]
  }
  if(id==='crystal-seal') {
    const crystals:BeamSegment[]=[]
    for(let i=0;i<6;i++) {
      const angle=i*Math.PI/3, cx=1.12*Math.cos(angle), cz=1.12*Math.sin(angle)
      const top:Point=[cx*1.09,.72,cz*1.09],bottom:Point=[cx,.10,cz]
      for(let j=0;j<3;j++) {
        const a=angle+j*2*Math.PI/3, corner:Point=[cx+.1*Math.cos(a),.39,cz+.1*Math.sin(a)]
        crystals.push({start:bottom,end:corner,width:.035,delay:8+i%3},{start:corner,end:top,width:.029,delay:10+i%3})
      }
    }
    return [
      {name:'外环',color:'#6689dd',duration:21,beams:ring(1.4,.045,24,.06,0,6)},
      {name:'内六角',color:'#b5f6ff',duration:15,beams:ring(.85,.075,6,.035,4,4)},
      {name:'晶簇',color:'#9fe8ff',duration:12,beams:crystals},
    ]
  }
  return [
    {name:'地面预警',color:'#de9b5a',duration:14,beams:ring(1.16,.045,20,.055,0,4)},
    {name:'主光柱',color:'#fad9a0',duration:6,beams:[{start:[0,.06,0],end:[0,5.2,0],width:.35,delay:14}]},
    {name:'光柱内芯',color:'#fff7df',duration:4,beams:[{start:[0,.06,.035],end:[0,5.2,.035],width:.11,delay:14}]},
    {name:'余辉环',color:'#e3ad79',duration:7,beams:ring(1.65,.09,24,.04,17,3)},
  ]
}
