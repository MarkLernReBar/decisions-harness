"""The live client against a stub route, in a real browser.

A tiny HTTP server serves the built canvas at /surface/ and answers POST /api/jobs and
/api/jobs/answer with fabricated NDJSON, one scenario per request prefix:

- `netduring-`   two good lines, then the socket closes mid-stream (F1);
- `fiftythree-`  a 503; on the retried POST, a real stream that holds open (F2);
- `slowecho-`    a request card, then the answer echoes 6 s later (F3, F4);
- `answerdie-`   a request card; the route accepts the answer and the stream dies before
                 echoing it; the retried run asks the same request again (review N1);
- `late-`        a request card whose answer hangs 3.5 s and is then refused, while its
                 stream dies at 1 s; the retried run asks the same request again (review L1);
- `choice-`      a 300 with a choice; "None of these" starts nothing, and picking a
                 candidate re-posts the exact {request, material, libraryJob, chosenFrom} body.

CHECK_PATH=f1|f2|f3|f4|f5|gatedigest|classify|choice runs a single path; unset runs all. Zero console errors
on every path. The classify path opens a definition's classify card, answers it, and asserts the
exact answer body the canvas posted.
"""
import json
import os
import socket
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

import job_runner as jr
from choice_card import answer_none_of_these, wait_for_choice_card

SURFACE = Path(__file__).resolve().parents[2]
DIST = SURFACE / 'dist'
ONLY = os.environ.get('CHECK_PATH') or None
results = {}

FRAME = {
    'op': 'job.framed',
    'frame': {
        'jobId': 'stub-1', 'tenantId': 'tenant-stub', 'trigger': 'request', 'request': 'x', 'material': [],
        'doneWhen': [{'id': 'c1', 'text': 'The sender has the records.', 'shape': 'screen', 'check': {'kind': 'operator-attests', 'statement': 'The sender has the records.'}, 'source': 'library', 'basis': 'partner'}],
    },
    'by': {'kind': 'code'},
}
PROGRAM = {
    'op': 'program.set',
    'program': {'programId': 'p1', 'source': 'library', 'libraryJob': 'T02', 'stages': [{'stageId': 's1', 'shape': 'screen', 'title': 'Confirm', 'regions': [], 'checks': ['c1']}]},
    'reason': 'The library program for the stub scenario.',
    'by': {'kind': 'decision', 'model': 'stub'},
}
STAGE = {'op': 'stage.started', 'stageId': 's1', 'status': 'Asking the operator', 'by': {'kind': 'code'}}
REQUEST_OP = {
    'op': 'input.requested', 'requestId': 'r1', 'stageId': 's1', 'criterionId': 'c1',
    'kind': 'attest', 'prompt': 'Confirm that the sender has the records.', 'by': {'kind': 'code'},
}
GATE_DIGEST = 'sha256:' + '8' * 64
GATE_FRAME = {
    'op': 'job.framed',
    'frame': {
        'jobId': 'stub-g', 'tenantId': 'tenant-stub', 'trigger': 'request', 'request': 'g', 'material': [],
        'doneWhen': [{'id': 'gc1', 'text': 'The change lands.', 'shape': 'change', 'check': {'kind': 'readback-matches'}, 'source': 'library', 'basis': 'shape'}],
    },
    'by': {'kind': 'code'},
}
GATE_PROGRAM = {
    'op': 'program.set',
    'program': {'programId': 'pg', 'source': 'library', 'libraryJob': 'T05', 'stages': [{'stageId': 'gs1', 'shape': 'change', 'title': 'Ship the change', 'regions': [], 'checks': ['gc1']}]},
    'reason': 'The stub scenario.',
    'by': {'kind': 'decision', 'model': 'stub'},
}
GATE_STAGE = {'op': 'stage.started', 'stageId': 'gs1', 'status': 'Shipping', 'by': {'kind': 'code'}}
GATE_REGION = {
    'op': 'region.opened', 'stageId': 'gs1',
    'region': {'regionId': 'gw', 'kind': 'write-set', 'title': 'Ship the change', 'extent': {'rows': 1}},
    'by': {'kind': 'code'},
}
CLASSIFY_FRAME = {
    'op': 'job.framed',
    'frame': {
        'jobId': 'stub-c', 'tenantId': 'tenant-stub', 'trigger': 'request', 'request': 'classify', 'material': [],
        'doneWhen': [{'id': 'c1', 'text': 'A colleague classifies an unseen case.', 'shape': 'communicate', 'check': {'kind': 'teaching-check'}, 'source': 'library', 'basis': 'shape'}],
    },
    'by': {'kind': 'code'},
}
CLASSIFY_PROGRAM = {
    'op': 'program.set',
    'program': {'programId': 'pc', 'source': 'library', 'libraryJob': 'N13', 'stages': [{'stageId': 's1', 'shape': 'communicate', 'title': 'Check a colleague', 'regions': [], 'checks': ['c1']}]},
    'reason': 'The stub classify scenario.',
    'by': {'kind': 'decision', 'model': 'stub'},
}
CLASSIFY_STAGE = {'op': 'stage.started', 'stageId': 's1', 'status': 'Asking a colleague to classify', 'by': {'kind': 'code'}}
CLASSIFY_DEF_REGION = {'op': 'region.opened', 'stageId': 's1', 'region': {'regionId': 'def', 'kind': 'definition', 'title': 'The booking type'}, 'by': {'kind': 'code'}}
CLASSIFY_DEF = {
    'op': 'definition.set', 'regionId': 'def', 'definitionId': 'd1', 'subject': 'The booking type of a case',
    'fields': [{'field': 'kind', 'label': 'Kind', 'type': 'text'}],
    'classes': [{'classId': 'a', 'label': 'Class A', 'when': {'field': 'kind', 'op': 'eq', 'value': 'a'}}, {'classId': 'b', 'label': 'Class B'}],
    'receipts': [{'sourceId': 'crm', 'recordId': 'r-1'}], 'by': {'kind': 'code'},
}
CLASSIFY_TEACH_REGION = {'op': 'region.opened', 'stageId': 's1', 'region': {'regionId': 't1', 'kind': 'teaching-check', 'title': 'An unseen case'}, 'by': {'kind': 'code'}}
CLASSIFY_REQUEST = {
    'op': 'input.requested', 'requestId': 'r1', 'stageId': 's1', 'criterionId': 'c1', 'kind': 'classify',
    'prompt': 'Which class is this case?', 'definitionId': 'd1',
    'case': {'caseId': 'case-x', 'label': 'A case of kind a', 'facts': {'kind': 'a'}, 'receipts': [{'sourceId': 'crm', 'recordId': 'r-2'}]},
    'by': {'kind': 'code'},
}
CLASSIFY_OPS = [CLASSIFY_FRAME, CLASSIFY_PROGRAM, CLASSIFY_STAGE, CLASSIFY_DEF_REGION, CLASSIFY_DEF, CLASSIFY_TEACH_REGION, CLASSIFY_REQUEST]

def send_classify_tail(handler, class_id):
    # The operator's class echoed back as the server records it: fields.recorded with the one
    # field `class`, then the teaching check and the end.
    try:
        def send(op):
            payload = (json.dumps(op) + '\n').encode()
            handler.wfile.write(f'{len(payload):x}\r\n'.encode() + payload + b'\r\n')
            handler.wfile.flush()
        send({'op': 'fields.recorded', 'stageId': 's1', 'subject': 'case-x', 'values': [{'field': 'class', 'value': class_id, 'receipts': []}], 'requestId': 'r1', 'by': {'kind': 'operator'}})
        send({'op': 'teaching.checked', 'regionId': 't1', 'definitionId': 'd1', 'cases': [{'caseId': 'case-x', 'label': 'A case of kind a', 'facts': {'kind': 'a'}, 'receipts': [{'sourceId': 'crm', 'recordId': 'r-2'}], 'classId': 'a', 'answer': {'classId': class_id, 'requestId': 'r1'}}], 'by': {'kind': 'code'}})
        send({'op': 'criterion.checked', 'criterionId': 'c1', 'met': True, 'evidence': [], 'by': {'kind': 'code'}})
        send({'op': 'job.ended', 'outcome': 'done', 'criteria': [{'criterionId': 'c1', 'met': True}], 'by': {'kind': 'code'}})
        handler.wfile.write(b'0\r\n\r\n')
        handler.wfile.flush()
    except Exception:
        pass

GATE_OP = {
    'op': 'gate.requested', 'gateId': 'gate-g1', 'stageId': 'gs1',
    'action': {'actionId': 'a-g1', 'kind': 'record.write', 'destination': 'stub/sandbox', 'summary': 'One enrollment removed.', 'digest': GATE_DIGEST},
    'preview': {'writes': [{'recordId': 'e1', 'object': 'enrollment', 'field': 'status', 'before': 'active', 'after': 'removed'}]},
    'replay': {
        'agrees': True, 'replayed': 3, 'differences': [],
        'read': [
            {'recordId': 'e1', 'object': 'enrollment', 'field': 'status', 'value': 'removed'},
            {'recordId': 'e2', 'object': 'enrollment', 'field': 'status', 'value': 'active'},
        ],
        'changed': [{'recordId': 'e1', 'object': 'enrollment', 'field': 'status'}],
    },
    'wayBack': 'The stub keeps history.',
    'controls': [{'recordId': 'e2', 'object': 'enrollment', 'field': 'status', 'value': 'active', 'why': 'A prospect stays enrolled.'}],
    'by': {'kind': 'code'},
}


def send_gate_tail(handler):
    try:
        def send(payload):
            handler.wfile.write(f'{len(payload):x}\r\n'.encode() + payload + b'\r\n')
            handler.wfile.flush()
        send(json.dumps({'op': 'gate.answered', 'gateId': 'gate-g1', 'answer': 'approved', 'digest': GATE_DIGEST, 'by': {'kind': 'operator'}}).encode() + b'\n')
        send(json.dumps({'op': 'write.applied', 'gateId': 'gate-g1', 'digest': GATE_DIGEST, 'applied': 1, 'by': {'kind': 'code'}}).encode() + b'\n')
        send(json.dumps({'op': 'readback.checked', 'gateId': 'gate-g1', 'matches': True, 'checked': 1, 'differences': [],
                         'read': [{'recordId': 'e1', 'object': 'enrollment', 'field': 'status', 'value': 'removed'}],
                         'changed': [{'recordId': 'e1', 'object': 'enrollment', 'field': 'status'}], 'by': {'kind': 'code'}}).encode() + b'\n')
        send(json.dumps({'op': 'criterion.checked', 'criterionId': 'gc1', 'met': True, 'evidence': [], 'by': {'kind': 'code'}}).encode() + b'\n')
        send(json.dumps({'op': 'job.ended', 'outcome': 'done', 'criteria': [{'criterionId': 'gc1', 'met': True}], 'by': {'kind': 'code'}}).encode() + b'\n')
        handler.wfile.write(b'0\r\n\r\n')
        handler.wfile.flush()
    except Exception:
        pass
CHOICE_BODY = {
    'request': 'choice-a list the model cannot place',
    'reason': 'The decision model cannot tell the nearest library jobs apart: T02 — "Screen a list before outreach" cleared τ but its margin over M08 was 0.62 in log-odds, below δ=1.0. Choose the job to run among T02 (score 0.9802), M08 (score 0.9507).',
    'candidates': [
        {'jobId': 'T02', 'title': 'Screen a list before outreach', 'triggerText': 'A sender plans to load a sequence or campaign.', 'score': 0.9802, 'logOdds': 3.903},
        {'jobId': 'M08', 'title': 'Check the first follow-up after an event', 'triggerText': 'Field Marketing has passed an attendee list to regional teams.', 'score': 0.9507, 'logOdds': 2.958},
    ],
}

ECHO = {'op': 'criterion.checked', 'criterionId': 'c1', 'met': True, 'evidence': [], 'requestId': 'r1', 'by': {'kind': 'operator'}}
ENDED = {'op': 'job.ended', 'outcome': 'done', 'criteria': [{'criterionId': 'c1', 'met': True}], 'by': {'kind': 'code'}}

# The editable comparison (ADR 0012): a plan stage with a scenario set and an open scenario
# request; the answer echoes scenario.changed and scenario.recalculated, built from the body
# the canvas posted.
S_FRAME = {
    'op': 'job.framed',
    'frame': {
        'jobId': 'stub-plan', 'tenantId': 'tenant-stub', 'trigger': 'request', 'request': 'p', 'material': [],
        'doneWhen': [{'id': 'pc1', 'text': 'Changing one input recalculates both cases and the gap.', 'shape': 'plan', 'check': {'kind': 'scenario-recalculates'}, 'source': 'library', 'basis': 'shape'}],
    },
    'by': {'kind': 'code'},
}
S_PROGRAM = {
    'op': 'program.set',
    'program': {'programId': 'ps', 'source': 'library', 'libraryJob': 'N04', 'stages': [{'stageId': 'ps1', 'shape': 'plan', 'title': 'Model the change', 'regions': [], 'checks': ['pc1']}]},
    'reason': 'The stub plan scenario.',
    'by': {'kind': 'decision', 'model': 'stub'},
}
S_STAGE = {'op': 'stage.started', 'stageId': 'ps1', 'status': 'Setting the scenario', 'by': {'kind': 'code'}}
S_REGION = {'op': 'region.opened', 'stageId': 'ps1', 'region': {'regionId': 'sinputs', 'kind': 'scenario-inputs', 'title': 'Inputs'}, 'by': {'kind': 'code'}}
S_GAP = {'op': 'region.opened', 'stageId': 'ps1', 'region': {'regionId': 'sgap', 'kind': 'gap', 'title': 'Gap'}, 'by': {'kind': 'code'}}
S_SCENARIO = {
    'op': 'scenario.set', 'stageId': 'ps1', 'scenarioId': 'sc1', 'label': 'A price and its revenue',
    'baselineLabel': 'Today', 'scenarioLabel': 'Price raised',
    'steps': [
        {'stepId': 'price', 'label': 'Unit price', 'op': 'input', 'inputs': [], 'baseline': 10, 'scenario': 12, 'gap': 2, 'receipts': [{'sourceId': 'price-list', 'recordId': 'price-1', 'field': 'amount'}]},
        {'stepId': 'units', 'label': 'Units sold', 'op': 'input', 'inputs': [], 'baseline': 10, 'scenario': 10, 'gap': 0, 'receipts': [{'sourceId': 'orders', 'recordId': 'orders-1', 'field': 'units'}]},
        {'stepId': 'revenue', 'label': 'Revenue', 'op': 'product', 'inputs': ['price', 'units'], 'baseline': 100, 'scenario': 120, 'gap': 20, 'receipts': []},
    ],
    'series': [{'seriesId': 'revenue', 'label': 'Revenue', 'unit': 'USD', 'points': [{'period': 'Q1', 'stepId': 'revenue'}]}],
    'by': {'kind': 'code'},
}
S_REQUEST = {'op': 'input.requested', 'requestId': 'rq1', 'stageId': 'ps1', 'criterionId': 'pc1', 'kind': 'scenario', 'scenarioId': 'sc1', 'prompt': 'Change one input, such as the price, to see both cases and the gap recalculate.', 'by': {'kind': 'code'}}

# The tail the stream sends after the canvas posts the person's change: the change itself,
# then the recalculation it starts, then the criterion and the end.
def scenario_tail(body):
    step_id = str(body.get('stepId', 'price'))
    price_b, price_s = 10, 12
    if step_id == 'price':
        if isinstance(body.get('baseline'), (int, float)):
            price_b = body['baseline']
        if isinstance(body.get('scenario'), (int, float)):
            price_s = body['scenario']
    change = {'op': 'scenario.changed', 'scenarioId': 'sc1', 'changeId': 'change-rq1', 'stepId': step_id, 'requestId': 'rq1', 'by': {'kind': 'operator'}}
    if isinstance(body.get('baseline'), (int, float)):
        change['baseline'] = body['baseline']
    if isinstance(body.get('scenario'), (int, float)):
        change['scenario'] = body['scenario']
    steps = [
        {'stepId': 'price', 'baseline': price_b, 'scenario': price_s, 'gap': price_s - price_b},
        {'stepId': 'units', 'baseline': 10, 'scenario': 10, 'gap': 0},
        {'stepId': 'revenue', 'baseline': price_b * 10, 'scenario': price_s * 10, 'gap': price_s * 10 - price_b * 10},
    ]
    return [
        change,
        {'op': 'scenario.recalculated', 'scenarioId': 'sc1', 'changeId': 'change-rq1', 'steps': steps, 'by': {'kind': 'code'}},
        {'op': 'criterion.checked', 'criterionId': 'pc1', 'met': True, 'evidence': [], 'by': {'kind': 'code'}},
        {'op': 'job.ended', 'outcome': 'done', 'criteria': [{'criterionId': 'pc1', 'met': True}], 'by': {'kind': 'code'}},
    ]


pending_tail = []


def ndjson(*ops):
    return ''.join(json.dumps(op) + '\n' for op in ops)


class Stub(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def do_GET(self):
        path = self.path.split('?')[0]
        if path.startswith('/surface/assets/'):
            name = path.rsplit('/', 1)[-1]
            body = (DIST / 'assets' / name).read_bytes()
            kind = 'text/css' if name.endswith('.css') else 'text/javascript'
            self.send_response(200)
            self.send_header('Content-Type', kind + '; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path == '/surface/' or path == '/surface':
            body = (DIST / 'index.html').read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_POST(self):
        length = int(self.headers.get('Content-Length', '0'))
        body = json.loads(self.rfile.read(length) or b'{}')
        request = str(body.get('request', ''))
        if not (self.headers.get('Origin', '').startswith('http') and self.headers.get('Content-Type') == 'application/json'):
            self.send_response(403)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        if self.path == '/api/jobs':
            jobs_bodies.append(dict(body))
            self.handle_jobs(request, body)
        elif self.path == '/api/jobs/answer':
            self.handle_answer(body)
        else:
            self.send_response(404)
            self.send_header('Content-Length', '0')
            self.end_headers()

    def handle_jobs(self, request, body):
        post_count['jobs'] = post_count.get('jobs', 0) + 1
        if request.startswith('choice-'):
            if body.get('chosenFrom'):
                # The re-post runs the chosen job and ends done.
                checked = {'op': 'criterion.checked', 'criterionId': 'c1', 'met': True, 'evidence': [], 'by': {'kind': 'code'}}
                self.stream_ops([FRAME, PROGRAM, checked, ENDED], close_after=True)
            else:
                payload = json.dumps(CHOICE_BODY).encode()
                self.send_response(300)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
            return
        if request.startswith('netduring-'):
            # Two good lines, then the connection dies without the final chunk: to the
            # browser this is a network failure during the stream, not a clean end.
            self.send_response(200)
            self.send_header('Content-Type', 'application/x-ndjson')
            self.send_header('Transfer-Encoding', 'chunked')
            self.end_headers()
            for op in (FRAME, PROGRAM):
                payload = (json.dumps(op) + '\n').encode()
                self.wfile.write(f'{len(payload):x}\r\n'.encode() + payload + b'\r\n')
                self.wfile.flush()
            self.close_connection = True  # no 0-chunk: the socket closes mid-stream
            return
        if request.startswith('fiftythree-'):
            if post_count['jobs'] >= 2:
                # The retry: a real stream that opens the request card, holds, and echoes
                # the operator's answer when it comes.
                self.stream_ops([FRAME, PROGRAM, STAGE, REQUEST_OP], hold_then_finish=True, echo=True)
            else:
                payload = json.dumps({'error': 'Local models are starting.'}).encode()
                self.send_response(503)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)
            return
        if request.startswith('scenarioedit-'):
            pending_tail.clear()
            self.stream_ops([S_FRAME, S_PROGRAM, S_STAGE, S_REGION, S_GAP, S_SCENARIO, S_REQUEST], hold_then_finish=True, echo=True)
            return
        if request.startswith('slowecho-'):
            self.stream_ops([FRAME, PROGRAM, STAGE, REQUEST_OP], hold_then_finish=True, echo=True)
            return
        if request.startswith('gatedigest-'):
            # A gate with an exact action; the answer route records what the canvas posts.
            self.stream_ops([GATE_FRAME, GATE_PROGRAM, GATE_STAGE, GATE_REGION, GATE_OP], hold_then_finish=False, echo=False)
            threading.Timer(1.0, send_gate_tail, args=(self,)).start()
            return
        if request.startswith('late-'):
            if post_count['jobs'] >= 2:
                # The retry asks the same request again, and echoes its answer.
                self.stream_ops([FRAME, PROGRAM, STAGE, REQUEST_OP], hold_then_finish=True, echo=True)
            else:
                # Open the request card; the operator's answer hangs past this stream's end.
                late_answer['pending'] = True
                self.stream_ops([FRAME, PROGRAM, STAGE, REQUEST_OP])
                threading.Timer(1.0, cut, args=(self,)).start()
            return
        if request.startswith('classify-'):
            # A definition, a classify request and its teaching check; holds for the answer.
            classify_pending['handler'] = self
            self.stream_ops(CLASSIFY_OPS, hold_then_finish=False)
            return
        if request.startswith('answerdie-'):
            if post_count['jobs'] >= 2:
                # The retry asks the same request, and echoes its answer.
                self.stream_ops([FRAME, PROGRAM, STAGE, REQUEST_OP], hold_then_finish=True, echo=True)
            else:
                # Open the request card and hold; the accepted answer kills this stream.
                self.stream_ops([FRAME, PROGRAM, STAGE, REQUEST_OP])
                die_after_answer['handler'] = self
            return
        self.send_response(400)
        payload = json.dumps({'error': 'Unknown stub scenario.'}).encode()
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def handle_answer(self, body):
        if body.get('kind') == 'gate':
            answer_bodies.append(dict(body))
        if body.get('kind') == 'classify':
            answer_bodies.append(dict(body))
        if body.get('kind') == 'scenario':
            answer_bodies.append(dict(body))
            pending_tail.clear()
            pending_tail.extend(scenario_tail(body))
            payload = json.dumps({'accepted': True}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            self.wfile.flush()
            return
        if self.path and self.headers.get('X-Job-Capability') is None:
            self.send_response(404)
            payload = json.dumps({'error': 'No active job matches this capability.'}).encode()
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        if late_answer['pending']:
            # late-: the first answer is refused only after its run has been replaced.
            late_answer['pending'] = False
            time.sleep(3.5)
            self.send_response(422)
            payload = json.dumps({'error': 'The value must be text.'}).encode()
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        if body.get('kind') == 'classify':
            payload = json.dumps({'accepted': True}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            self.wfile.flush()
            answer_events.append('classify')
            victim, classify_pending['handler'] = classify_pending['handler'], None
            if victim is not None:
                threading.Timer(0.6, send_classify_tail, args=(victim, str(body.get('classId', 'a')))).start()
            return
        if body.get('kind') == 'attest':
            payload = json.dumps({'accepted': True}).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            self.wfile.flush()
            answer_events.append('attest')
            # answerdie-: the answer was accepted, and the stream dies before it echoes.
            victim, die_after_answer['handler'] = die_after_answer['handler'], None
            if victim is not None:
                try:
                    victim.connection.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
            return
        self.send_response(422)
        payload = json.dumps({'error': 'The value must be text.'}).encode()
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def stream_ops(self, ops, hold_then_finish=False, echo=False, close_after=False):
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson')
        self.send_header('X-Job-Capability', 'stub-capability-1')
        self.send_header('Transfer-Encoding', 'chunked')
        self.end_headers()

        def chunk(payload):
            self.wfile.write(f'{len(payload):x}\r\n'.encode() + payload + b'\r\n')
            self.wfile.flush()

        for op in ops:
            chunk(json.dumps(op).encode() + b'\n')
        if hold_then_finish:
            threading.Timer(6.0 if echo else 2.0, finish, args=(self, echo)).start()
        elif close_after:
            self.wfile.write(b'0\r\n\r\n')
            self.wfile.flush()


def finish(handler, echo):
    try:
        tail = pending_tail if pending_tail else ([ECHO] if echo else [])
        def send():
            for op in tail:
                handler.wfile.write(f"{len(json.dumps(op)) + 1:x}\r\n".encode() + json.dumps(op).encode() + b'\n\r\n')
                handler.wfile.flush()
            done = json.dumps(ENDED) + '\n'
            handler.wfile.write(f'{len(done):x}\r\n'.encode() + done.encode() + b'\r\n')
            handler.wfile.write(b'0\r\n\r\n')
            handler.wfile.flush()
        send()
    except Exception:
        pass


def cut(handler):
    # The stream dies without its final chunk.
    try:
        handler.connection.shutdown(socket.SHUT_RDWR)
    except OSError:
        pass


answer_events = []
post_count = {'jobs': 0}
answer_bodies = []
jobs_bodies = []
die_after_answer = {'handler': None}
late_answer = {'pending': False}
classify_pending = {'handler': None}


def main():
    subprocess.run(['npm', 'run', 'build'], cwd=SURFACE, check=True, capture_output=True)
    port = jr.pick_port()
    server = ThreadingHTTPServer(('127.0.0.1', port), Stub)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    origin = f'http://127.0.0.1:{port}'
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chrome', headless=True)

            # The stub's own planted failures log in Chromium's network console; those
            # messages are the scenario, not the app's, so they are not app errors.
            network_noise = (
                'Failed to load resource: net::ERR_INCOMPLETE_CHUNKED_ENCODING',
                'Failed to load resource: the server responded with a status of 300 (Multiple Choices)',
                'Failed to load resource: the server responded with a status of 503 (Service Unavailable)',
                'Failed to load resource: the server responded with a status of 422 (Unprocessable Content)',
            )

            def open_page(name):
                context = browser.new_context(viewport={'width': 1280, 'height': 900})
                page = context.new_page()
                errors = []
                page.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
                page.on('console', lambda m: errors.append('console.' + m.type + ': ' + m.text)
                        if m.type in ('error', 'warning') and not any(noise in m.text for noise in network_noise) else None)
                page.goto(origin + '/surface/')
                # The Send button is disabled until the draft has text; it is the
                # composer's own gate, so the check waits for it to be visible.
                page.wait_for_selector('[data-composer="send"]')
                return context, page, errors

            def send(page, text):
                page.fill('textarea[aria-label="Request"]', text)
                page.click('[data-composer="send"]')

            if ONLY is None or ONLY == 'f1':
                # F1: a network failure during the stream shows an error card with Try
                # again, and the composer recovers.
                context, page, errors = open_page('f1')
                post_count['jobs'] = 0
                send(page, 'netduring-the source went away')
                try:
                    page.wait_for_selector('.error-card', timeout=15000)
                except Exception:
                    results.setdefault('f1', {})['error_card'] = False
                else:
                    results.setdefault('f1', {})['error_card'] = True
                message = page.locator('.error-card').inner_text() if page.locator('.error-card').count() else ''
                try_again = page.locator('.error-card button[data-retry]').count()
                time.sleep(1.5)
                composer_enabled = page.locator('textarea[aria-label="Request"]').is_enabled()
                send_label = page.locator('[data-composer="send"]').text_content()
                results['f1'].update(
                    message=message, try_again=try_again, composer_enabled=composer_enabled,
                    send_label=send_label, errors=errors,
                )
                context.close()

            if ONLY is None or ONLY == 'f2':
                # F2: Try again runs under the same running gate as Send — the composer is
                # disabled and no second request can go out over the retried stream.
                context, page, errors = open_page('f2')
                post_count['jobs'] = 0
                send(page, 'fiftythree-the models are still waking')
                page.wait_for_selector('.error-card button[data-retry]', timeout=10000)
                page.click('.error-card button[data-retry]')
                page.wait_for_selector('[data-request="r1"]', timeout=10000)
                time.sleep(0.6)
                textarea_disabled = page.locator('textarea[aria-label="Request"]').is_disabled()
                send_label = page.locator('[data-composer="send"]').text_content()
                post_count_during = post_count['jobs']
                results['f2'] = dict(
                    textarea_disabled=textarea_disabled, send_label=send_label,
                    posts_during_retry=post_count_during, errors=errors,
                )
                # The operator answers; the stream echoes and the job ends done.
                page.click('[data-request="r1"] button[data-answer="confirm"]')
                page.wait_for_selector('.outcome', timeout=20000)
                results['f2']['outcome'] = page.locator('.outcome').inner_text()
                context.close()

            if ONLY is None or ONLY == 'gatedigest':
                # The gate answer's digest: approve posts {kind, gateId, answer, digest}
                # with the digest the canvas showed, not the old two-key body.
                context, page, errors = open_page('gatedigest')
                answer_bodies.clear()
                send(page, 'gatedigest-the exact action')
                page.wait_for_selector('[data-region="gw"] button[data-gate="approve"]', timeout=10000)
                shown_digest = page.evaluate("() => document.querySelector('.gate .by')?.textContent ?? ''")
                page.click('[data-region="gw"] button[data-gate="approve"]')
                page.wait_for_selector('.outcome', timeout=15000)
                time.sleep(0.5)
                results['gatedigest'] = dict(
                    shown_digest=shown_digest,
                    posted=list(answer_bodies),  # a copy: later paths clear the shared list
                    errors=errors,
                )
                context.close()

            if ONLY is None or ONLY == 'f3':
                # F3: the answer's controls stay disabled from the click until the stream
                # echoes the answer back; F4: attach is off while the job runs.
                context, page, errors = open_page('f3')
                send(page, 'slowecho-a request the operator answers')
                page.wait_for_selector('[data-request="r1"] button[data-answer="confirm"]', timeout=10000)
                page.click('[data-request="r1"] button[data-answer="confirm"]')
                time.sleep(0.4)
                disabled_at_04 = page.locator('[data-request="r1"] button[data-answer="confirm"]').is_disabled()
                time.sleep(1.2)
                disabled_at_16 = page.locator('[data-request="r1"] button[data-answer="confirm"]').is_disabled()
                attach_disabled = page.locator('input[type="file"]').is_disabled()
                page.wait_for_selector('[data-request="r1"] .request-line', timeout=15000)
                answered_line = page.locator('[data-request="r1"] .request-line').inner_text()
                results['f3'] = dict(
                    disabled_at_04=disabled_at_04, disabled_at_16=disabled_at_16,
                    attach_disabled=attach_disabled, answered_line=answered_line, errors=errors,
                )
                context.close()

            if ONLY is None or ONLY == 'f4':
                # Review N1: the route accepted an answer and the stream died before echoing
                # it. Try again asks the same request again; its controls must work, and the
                # job must be able to finish.
                context, page, errors = open_page('f4')
                post_count['jobs'] = 0
                answer_events.clear()
                send(page, 'answerdie-the stream dies after the answer')
                page.wait_for_selector('[data-request="r1"] button[data-answer="confirm"]', timeout=10000)
                page.click('[data-request="r1"] button[data-answer="confirm"]')
                page.wait_for_selector('.error-card button[data-retry]', timeout=15000)
                page.click('.error-card button[data-retry]')
                page.wait_for_selector('[data-request="r1"] button[data-answer="confirm"]', timeout=10000)
                time.sleep(0.5)
                confirm_enabled = page.locator('[data-request="r1"] button[data-answer="confirm"]').is_enabled()
                not_yet_enabled = page.locator('[data-request="r1"] button[data-answer="not-yet"]').is_enabled()
                outcome = ''
                if confirm_enabled:
                    page.click('[data-request="r1"] button[data-answer="confirm"]')
                    page.wait_for_selector('.outcome', timeout=20000)
                    outcome = page.locator('.outcome').inner_text()
                results['f4'] = dict(
                    confirm_enabled=confirm_enabled, not_yet_enabled=not_yet_enabled,
                    jobs=post_count['jobs'], answers=len(answer_events), outcome=outcome, errors=errors,
                )
                context.close()

            if ONLY is None or ONLY == 'f5':
                # Review L1: an answer still in flight when its run is replaced must not put
                # its refusal on the new run's card, which asks the same request again.
                context, page, errors = open_page('f5')
                post_count['jobs'] = 0
                answer_events.clear()
                send(page, 'late-the answer outlives its run')
                page.wait_for_selector('[data-request="r1"] button[data-answer="confirm"]', timeout=10000)
                clicked = time.monotonic()
                page.click('[data-request="r1"] button[data-answer="confirm"]')
                page.wait_for_selector('.error-card button[data-retry]', timeout=15000)
                page.click('.error-card button[data-retry]')
                deadline = time.monotonic() + 10
                while post_count['jobs'] < 2 and time.monotonic() < deadline:
                    time.sleep(0.05)
                page.wait_for_selector('[data-request="r1"] button[data-answer="confirm"]', timeout=10000)
                # The stale refusal arrives 3.5 s after the first click; read the card after it.
                time.sleep(max(0.0, clicked + 4.6 - time.monotonic()))
                refusals = page.locator('[data-request="r1"] .request-refused').all_inner_texts()
                confirm_enabled = page.locator('[data-request="r1"] button[data-answer="confirm"]').is_enabled()
                outcome = ''
                if confirm_enabled:
                    page.click('[data-request="r1"] button[data-answer="confirm"]')
                    page.wait_for_selector('.outcome', timeout=20000)
                    outcome = page.locator('.outcome').inner_text()
                results['f5'] = dict(
                    refusals=refusals, confirm_enabled=confirm_enabled, late_pending=late_answer['pending'],
                    jobs=post_count['jobs'], answers=len(answer_events), outcome=outcome, errors=errors,
                )
                context.close()

            if ONLY is None or ONLY == 'choice':
                # The choice card: a 300 offers the jobs the model cannot tell apart. "None of
                # these" starts nothing and returns the request to the composer; picking a
                # candidate re-posts the exact {request, material, libraryJob, chosenFrom} body.
                context, page, errors = open_page('choice')
                jobs_bodies.clear()
                post_count['jobs'] = 0
                send(page, 'choice-a list the model cannot place')
                card = wait_for_choice_card(page, timeout=10000)
                # The card reads at 390 px in dark mode with no horizontal overflow, and the
                # keyboard lands on a candidate (ADR 0008; the card's own buttons).
                phone_context = browser.new_context(viewport={'width': 390, 'height': 844}, color_scheme='dark')
                phone = phone_context.new_page()
                phone.goto(origin + '/surface/')
                phone.wait_for_selector('[data-composer="send"]')
                phone.fill('textarea[aria-label="Request"]', 'choice-a list the model cannot place')
                phone.click('[data-composer="send"]')
                phone.wait_for_selector('[data-choice-card]', timeout=10000)
                overflow = phone.evaluate("() => Math.max(0, ...[...document.querySelectorAll('.canvas *')].map(el => el.getBoundingClientRect().right - window.innerWidth))")
                focused_choice = phone.evaluate("() => document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.choice ?? null : null")
                phone_context.close()
                card_text = card.inner_text() if card is not None else ''
                jobs_after_offer = post_count['jobs']
                answer_none_of_these(page)
                time.sleep(0.5)
                none_posted = post_count['jobs'] - jobs_after_offer
                composer_text = page.locator('textarea[aria-label="Request"]').input_value()
                # Send again, and choose the first candidate this time.
                send(page, 'choice-a list the model cannot place')
                card = wait_for_choice_card(page, timeout=10000)
                keyboard_ok = card is not None and card.locator('.choice-candidate').first.is_enabled()
                page.click('[data-choice="T02"]')
                page.wait_for_selector('.outcome, .error-card', timeout=20000)
                outcome = page.locator('.outcome').inner_text() if page.locator('.outcome').count() else ''
                error_card = page.locator('.error-card').inner_text() if page.locator('.error-card').count() else ''
                results['choice'] = dict(
                    card_text=card_text, none_posted=none_posted, composer_text=composer_text,
                    keyboard_ok=keyboard_ok, phone_overflow=overflow, focused_choice=focused_choice,
                    posted=[body for body in jobs_bodies if body.get('chosenFrom')],
                    outcome=outcome, error_card=error_card, errors=errors,
                )
                context.close()

            if ONLY is None or ONLY == 'classify':
                # The classify card: the definition, the case's facts and the classes; answering
                # posts exactly {kind: 'classify', requestId, classId} and the echoed answer
                # collapses the card. The controls are off while the answer is in flight.
                context, page, errors = open_page('classify')
                answer_bodies.clear()
                answer_events.clear()
                class_calls = []
                page.on('request', lambda request: class_calls.append(request.url)
                        if request.url.endswith('/api/jobs/answer') else None)
                send(page, 'classify-a case the colleague classifies')
                page.wait_for_selector('[data-request="r1"] button[data-answer="classify"][data-class="a"]', timeout=10000)
                time.sleep(0.4)
                card_text = page.locator('[data-request="r1"]').inner_text()
                disabled_before = page.locator('[data-request="r1"] button[data-answer="classify"][data-class="b"]').is_enabled()
                page.click('[data-request="r1"] button[data-answer="classify"][data-class="a"]')
                time.sleep(0.15)
                disabled_in_flight = page.locator('[data-request="r1"] button[data-answer="classify"][data-class="a"]').is_disabled()
                page.wait_for_selector('[data-request="r1"] .request-line', timeout=15000)
                answered_line = page.locator('[data-request="r1"] .request-line').inner_text()
                page.wait_for_selector('.outcome', timeout=20000)
                outcome = page.locator('.outcome').inner_text()
                results['classify'] = dict(
                    posted=list(answer_bodies), card_text=card_text, disabled_before=disabled_before,
                    disabled_in_flight=disabled_in_flight, answered_line=answered_line, outcome=outcome,
                    answers=len(answer_events), errors=errors,
                )
                context.close()

            if ONLY is None or ONLY == 'p3scenario':
                # The editable comparison (ADR 0012): a non-number is refused inline and
                # nothing is sent; a number is disabled while in flight; the body is exactly
                # the person's change; the recalculated values roll in from the stream.
                context, page, errors = open_page('p3scenario')
                answer_bodies.clear()
                pending_tail.clear()
                send(page, 'scenarioedit-raise the price')
                page.wait_for_selector('[data-region-kind="scenario-inputs"] input[data-case="scenario"]', timeout=10000)
                page.fill('.scenario-input[data-step="price"] input[data-case="scenario"]', 'not-a-number')
                page.click('.scenario-input[data-step="price"] button[data-send="price"]')
                time.sleep(0.3)
                validation = page.locator('.scenario-input[data-step="price"] .scenario-input-error').inner_text()
                posted_before_correct = len(answer_bodies)
                page.fill('.scenario-input[data-step="price"] input[data-case="scenario"]', '15')
                page.click('.scenario-input[data-step="price"] button[data-send="price"]')
                time.sleep(0.4)
                pending_disabled = page.locator('.scenario-input[data-step="price"] input[data-case="scenario"]').is_disabled()
                page.wait_for_selector('.outcome', timeout=25000)
                time.sleep(0.5)
                results['p3scenario'] = dict(
                    validation=validation, posted_before_correct=posted_before_correct,
                    posted=[dict(body) for body in answer_bodies],
                    pending_disabled=pending_disabled,
                    start_differs=page.evaluate("() => document.querySelector('.scenario-input[data-step=\"price\"]')?.dataset.differs ?? 'absent'"),
                    price_scenario=page.evaluate("() => document.querySelector('.scenario-input[data-step=\"price\"] .scenario-value[data-case=\"scenario\"]')?.innerText ?? ''"),
                    revenue_gap=page.evaluate("() => document.querySelector('[data-gap-series=\"revenue\"] .gap-value')?.dataset.gap ?? 'absent'"),
                    outcome=page.locator('.outcome').inner_text() if page.locator('.outcome').count() else '',
                    errors=errors,
                )
                context.close()

            browser.close()
    finally:
        server.shutdown()
        server.server_close()

    expected = {
        'f1': lambda r: r.get('error_card') is True and 'The stream was interrupted' in r.get('message', '')
        and r.get('try_again') == 1 and r.get('composer_enabled') is True and r.get('send_label') == 'Send' and not r['errors'],
        'f2': lambda r: r['textarea_disabled'] is True and r['send_label'] == 'Running…'
        and r['posts_during_retry'] == 2 and r['outcome'].startswith('Done') and not r['errors'],
        'f3': lambda r: r['disabled_at_04'] is True and r['disabled_at_16'] is True
        and r['attach_disabled'] is True and r['answered_line'].startswith('confirmed · you') and not r['errors'],
        'f4': lambda r: r['confirm_enabled'] is True and r['not_yet_enabled'] is True
        and r['jobs'] == 2 and r['answers'] == 2 and r['outcome'].startswith('Done') and not r['errors'],
        'gatedigest': lambda r: (
            r['posted'] and 'sha256:88888888' in r['shown_digest']
            and any(body.get('kind') == 'gate' and body.get('gateId') == 'gate-g1'
                    and body.get('answer') == 'approved' and body.get('digest') == 'sha256:' + '8' * 64
                    for body in r['posted'])),
        'f5': lambda r: r['refusals'] == [] and r['confirm_enabled'] is True and r['late_pending'] is False
        and r['jobs'] == 2 and r['answers'] == 1 and r['outcome'].startswith('Done') and not r['errors'],
        'choice': lambda r: (
            r['posted'] == [{
                'request': 'choice-a list the model cannot place', 'material': [],
                'libraryJob': 'T02', 'chosenFrom': ['T02', 'M08'],
            }]
            and r['none_posted'] == 0
            and r['composer_text'] == 'choice-a list the model cannot place'
            and 'Screen a list before outreach' in r['card_text'] and 'Check the first follow-up after an event' in r['card_text']
            and 'below δ' in r['card_text']
            and r['keyboard_ok'] is True
            and r['phone_overflow'] == 0
            and r['focused_choice'] == 'T02'
            and r['outcome'].startswith('Done') and not r['errors']
        ),
        'classify': lambda r: (
            r['posted'] == [{'kind': 'classify', 'requestId': 'r1', 'classId': 'a'}]
            and 'The booking type' in r['card_text'] and 'Class A' in r['card_text'] and 'Kind' in r['card_text']
            and r['disabled_before'] is True and r['disabled_in_flight'] is True
            and r['answered_line'].startswith('recorded · you') and 'class: a' in r['answered_line']
            and r['outcome'].startswith('Done') and r['answers'] == 1 and not r['errors']
        ),
        'p3scenario': lambda r: (
            r['validation'] == '\u201cnot-a-number\u201d is not a number.'
            and r['posted_before_correct'] == 0
            and len(r['posted']) == 1
            and r['posted'][0] == {'kind': 'scenario', 'requestId': 'rq1', 'scenarioId': 'sc1', 'stepId': 'price', 'scenario': 15}
            and r['pending_disabled'] is True
            and r['start_differs'] == 'true'
            and r['price_scenario'] == '15'
            and r['revenue_gap'] == '50'
            and r['outcome'].startswith('Done')
            and not r['errors']),
    }
    paths = [name for name in expected if ONLY is None or name == ONLY]
    failed = sorted(name for name in paths if name not in results or results[name].get('errors') or not expected[name](results[name]))
    ok = not failed
    print(json.dumps(results, indent=1))
    print('STUB CHECK:', 'PASS' if ok else 'FAIL ' + ', '.join(failed))
    sys.exit(0 if ok else 1)


if __name__ == '__main__':
    main()
