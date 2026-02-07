import Fastify from 'fastify';
import fastifyFormBody from '@fastify/formbody';
import fastifyWs from '@fastify/websocket';
import { randomUUID } from "node:crypto";
import { fromNodeProviderChain } from "@aws-sdk/credential-providers";
import { S2SBidirectionalStreamClient, StreamSession } from './nova-client';
import {mulaw} from 'alawmulaw';
import { Twilio } from "twilio"
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

//read the audio bytes from hello.pcm file
const helloAudioBytes = readFileSync(path.join(__dirname, '..', 'assets', 'hello.pcm'));

const apiSid = process.env.TWILIO_API_SID;
const apiSecret = process.env.TWILIO_API_SECRET;
const accountSid = process.env.TWILIO_ACCOUNT_SID;
const sipEndpoint = process.env.SIP_ENDPOINT;

const fromNumber = process.env.TWILIO_FROM_NUMBER;
const toNumber = process.env.TWILIO_VERIFIED_CALLER_ID;

const twClient = new Twilio(apiSid, apiSecret, {accountSid});


const promptFile = path.join(__dirname, '..', 'system-prompt.md');
const SYSTEM_PROMPT = existsSync(promptFile)
    ? readFileSync(promptFile, 'utf-8').trim()
    : (process.env.SYSTEM_PROMPT || "You are a helpful assistant. Keep your responses short.");

// Create the AWS Bedrock client (uses EC2 instance IAM role by default)
const bedrockClient = new S2SBidirectionalStreamClient({
    requestHandlerConfig: {
        maxConcurrentStreams: 10,
    },
    clientConfig: {
        region: process.env.AWS_REGION || "us-east-1",
        credentials: fromNodeProviderChain()
    }
});


const sipTwiml = `
<Response>
    <Say>Hang on for a moment while I forward the call to an agent</Say>
    <Pause length="1"/>
    <Dial>
    <Sip>${sipEndpoint}</Sip>
</Dial>
</Response>
`;

// Initialize Fastify
const fastify = Fastify();
fastify.register(fastifyFormBody);
fastify.register(fastifyWs);

// Root Route
fastify.get('/', async (request, reply) => {
    reply.send({ message: 'Twilio Media Stream Server is running!' });
});


// Route to initiate outbound calls to a phone number from Twilio
// Invoke this endpoint to initiate an outbound call
fastify.all('/outbound-call', async (request, reply) => {    

    const twimlResponse = `<?xml version="1.0" encoding="UTF-8"?>
                          <Response>
                              <Connect>
                                <Stream url="wss://${request.headers.host}/media-stream" />
                              </Connect>
                          </Response>`;
    

    const call = await twClient.calls.create({
        from: fromNumber,
        to: toNumber,
        twiml: twimlResponse,
      });

      reply.type('text/plain').send("Ok");

});


// Route for Twilio to handle incoming and outgoing calls
fastify.all('/incoming-call', async (request, reply) => {

    const twimlResponse = `<?xml version="1.0" encoding="UTF-8"?>
                          <Response>
                              <Connect>
                                <Stream url="wss://${request.headers.host}/media-stream" />
                              </Connect>
                          </Response>`;
    reply.type('text/xml').send(twimlResponse);
});


// Route for Twilio to handle incoming and outgoing calls
fastify.all('/failover', async (request, reply) => {

    reply.type('text/xml').send(sipTwiml);
});


// WebSocket route for media-stream
fastify.register(async (fastify) => {
    fastify.get('/media-stream', { websocket: true }, (connection, req) => {
        console.log('Client connected');

        //create a session
        const sessionId = randomUUID();   
        const session: StreamSession = bedrockClient.createStreamSession(sessionId);
        bedrockClient.initiateSession(sessionId) //initiate the session

        let callSid = '';
        // Handle incoming messages from Twilio
        connection.on('message', async (message) => {

            try {                
                const data = JSON.parse(message);
                //use streamSid as session id. little complicated in conference scenarios
                

                switch (data.event) {   
                    case 'connected':
                        console.log(`connected event ${message}`);
                        await session.setupPromptStart();  
                        break;
                    case 'start':                        
                        
                        await session.setupSystemPrompt(undefined, SYSTEM_PROMPT);                        
                        await session.setupStartAudio();

                        session.streamSid = data.streamSid;
                        callSid = data.start.callSid; //call sid to update while redirecting it to SIP endpoint
                        console.log(`Stream started streamSid: ${session.streamSid}, callSid: ${callSid}`);
                        
                        //send the audio bytes that say "hello" as to mimick the user greeting to allow model to speak first
                        await session.streamAudio(helloAudioBytes);
                        break;

                    case 'media':            
                        
                        if (!(session.streamSid)) break;
                        //convert from 8-bit mulaw to 16-bit LPCM
                        const audioInput = Buffer.from(data.media.payload, 'base64');
                        const pcmSamples = mulaw.decode(audioInput);
                        const audioBuffer = Buffer.from(pcmSamples.buffer);

                        await session.streamAudio(audioBuffer);                     
                        break;
                    
                    default:
                        console.log('Received non-media event:', data.event);
                        break;
                }
            } catch (error) {
                console.error('Error parsing message:', error, 'Message:', message);
                connection.close();
            }
        });

        // Handle connection close
        connection.on('close', () => {
            console.log('Client disconnected.');
        });


        /**
         * Handle all the Nova Sonic events
         */

        // Set up event handlers
        session.onEvent('contentStart', (data) => {
            console.log('contentStart:', data);
        });

        session.onEvent('textOutput', (data) => {
            console.log('Text output:', data.content.substring(0, 50) + '...');
        });

        session.onEvent('audioOutput', (data) => {
            // Decode base64 to get the PCM buffer
            const buffer = Buffer.from(data['content'], 'base64');
            // Convert to Int16Array (your existing code is correct here)
            const pcmSamples = new Int16Array(buffer.buffer, buffer.byteOffset, buffer.length / Int16Array.BYTES_PER_ELEMENT);
            // Encode to mulaw (8-bit)
            const mulawSamples = mulaw.encode(pcmSamples);
            // Convert to base64
            const payload = Buffer.from(mulawSamples).toString('base64');


            const audioResponse = { 
                    event: "media", 
                    media: { 
                        track: "outbound",
                        payload
                    } ,
                    "streamSid": session.streamSid
               }

            connection.send(JSON.stringify(audioResponse));
        });

        session.onEvent('error', (data) => {
            console.error('Error in session:', data);
        });

        session.onEvent('toolUse', async (data) => {
            console.log('Tool use detected:', data.toolName);
            if (data.toolName == 'support') {      
                console.log(`Transfering call id ${callSid}`);
                try {
                    await twClient.calls(callSid).update({twiml: sipTwiml});    
                } catch (error) {
                    console.log(error);
                }          
                
            }
        });

        session.onEvent('toolResult', (data) => {
            console.log('Tool result received');
        });

        session.onEvent('contentEnd', (data) => {
            console.log('Content end received');
            if (data["stopReason"] == "INTERRUPTED") {
                //since you received more media send a clear message
                const clearMessage = {
                    "event": "clear",
                    "streamSid": session.streamSid
                }
                connection.send(JSON.stringify(clearMessage));
            }
        });

        session.onEvent('streamComplete', () => {
            console.log('Stream completed for client:', session.streamSid);
        });



    });
});


const PORT = parseInt(process.env.PORT || '3000', 10);

fastify.listen({ host: '0.0.0.0', port: PORT }, (err) => {
    if (err) {
        console.error(err);
        process.exit(1);
    }
    console.log(`Server is listening on port ${PORT}`);
});

// Graceful shutdown on SIGTERM (sent by ECS when stopping tasks)
process.on('SIGTERM', async () => {
    console.log('SIGTERM received, shutting down gracefully...');
    await fastify.close();
    process.exit(0);
});
