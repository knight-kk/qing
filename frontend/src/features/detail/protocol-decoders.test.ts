import { describe, expect, it } from 'vitest';
import {
  decodeCBOR,
  decodeDnsPacket,
  decodeMessagePack,
  decodeProtobufWire,
  extractGraphQLPayload,
  stripGrpcFrame,
} from './protocol-decoders';

describe('protocol-decoders', () => {
  it('extracts GraphQL query, operationName, and variables', () => {
    const gql = extractGraphQLPayload(
      JSON.stringify({
        operationName: 'GetUser',
        query: 'query GetUser($id: ID!) { user(id: $id) { name } }',
        variables: { id: '42' },
      }),
    );
    expect(gql?.operationName).toBe('GetUser');
    expect(gql?.variables).toEqual({ id: '42' });
  });

  it('decodes MessagePack maps, strings, numbers, and booleans', () => {
    // { "a": 1, "ok": true }
    const bytes = new Uint8Array([0x82, 0xa1, 0x61, 0x01, 0xa2, 0x6f, 0x6b, 0xc3]);
    expect(decodeMessagePack(bytes)).toEqual({ a: 1, ok: true });
  });

  it('decodes CBOR maps, arrays, and negative integers', () => {
    // { "k": [-1, true] }
    const bytes = new Uint8Array([0xa1, 0x61, 0x6b, 0x82, 0x20, 0xf5]);
    expect(decodeCBOR(bytes)).toEqual({ k: [-1, true] });
  });

  it('decodes Protobuf raw wire fields and strips gRPC length-prefixed frame', () => {
    // field 1 varint 150 (08 96 01), field 2 string "hi" (12 02 68 69)
    const msg = new Uint8Array([0x08, 0x96, 0x01, 0x12, 0x02, 0x68, 0x69]);
    const framed = new Uint8Array([0, 0, 0, 0, msg.length, ...msg]);
    const unwrapped = stripGrpcFrame(framed);
    expect(unwrapped?.compressed).toBe(false);
    const fields = decodeProtobufWire(unwrapped!.payload);
    expect(fields).toHaveLength(2);
    expect(fields[0]).toMatchObject({ fieldNumber: 1, wireName: 'varint', value: '150' });
    expect(fields[1]).toMatchObject({ fieldNumber: 2, wireName: 'bytes', value: 'hi' });
  });

  it('decodes a DNS A record response packet', () => {
    // Header + Question example.com A + Answer 93.184.216.34
    const pkt = new Uint8Array([
      0x12, 0x34, 0x81, 0x80, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
      7, 0x65, 0x78, 0x61, 0x6d, 0x70, 0x6c, 0x65, 3, 0x63, 0x6f, 0x6d, 0,
      0x00, 0x01, 0x00, 0x01,
      0xc0, 0x0c, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x3c, 0x00, 0x04,
      93, 184, 216, 34,
    ]);
    const decoded = decodeDnsPacket(pkt);
    expect(decoded?.isResponse).toBe(true);
    expect(decoded?.rcodeName).toBe('NOERROR');
    expect(decoded?.questions[0]).toMatchObject({ name: 'example.com', typeName: 'A' });
    expect(decoded?.answers[0]).toMatchObject({ name: 'example.com', typeName: 'A', data: '93.184.216.34', ttl: 60 });
  });
});
