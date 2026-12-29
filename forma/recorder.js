class PCM extends AudioWorkletProcessor{
 process(inputs){
  const a=inputs[0]?.[0];if(a)this.port.postMessage(a)
  return true
 }
}
registerProcessor('pcm',PCM)
