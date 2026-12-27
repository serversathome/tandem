import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPageBoundary } from '../../web/src/pageBoundary.js';

class StubComponent {
  constructor(props) {
    this.props = props;
    this.state = null;
  }

  setState(next) {
    this.state = { ...this.state, ...next };
  }
}

const h = (type, props, ...children) => ({ type, props, children });
const PageBoundary = createPageBoundary(StubComponent, h);

test('getDerivedStateFromError captures the thrown error', () => {
  const err = new Error('boom');
  assert.deepEqual(PageBoundary.getDerivedStateFromError(err), { error: err });
});

test('render returns children when there is no error', () => {
  const child = { type: 'div', props: null, children: ['ok'] };
  const boundary = new PageBoundary({ children: child });
  assert.equal(boundary.render(), child);
});

test('render shows error-box with Error message and Try again button', () => {
  const boundary = new PageBoundary({ children: 'ok' });
  boundary.state = PageBoundary.getDerivedStateFromError(new Error('unexpected shape'));

  const tree = boundary.render();
  assert.equal(tree.type, 'div');
  assert.equal(tree.props.className, 'error-box');
  assert.equal(tree.children[0].children[0], 'This page ran into a problem.');
  assert.equal(tree.children[1].children[0], 'unexpected shape');

  const btn = tree.children[2];
  assert.equal(btn.type, 'button');
  assert.equal(btn.props.type, 'button');
  assert.equal(btn.props.className, 'btn sm');
  assert.equal(btn.children[0], 'Try again');
});

test('render falls back to String(error) for non-Error thrown values', () => {
  const boundary = new PageBoundary({ children: 'ok' });
  boundary.state = PageBoundary.getDerivedStateFromError('string failure');

  const tree = boundary.render();
  assert.equal(tree.children[1].children[0], 'string failure');
});

test('Try again button resets error state to null', () => {
  const boundary = new PageBoundary({ children: 'child-node' });
  boundary.state = PageBoundary.getDerivedStateFromError(new Error('boom'));

  const btn = boundary.render().children[2];
  btn.props.onClick();

  assert.deepEqual(boundary.state, { error: null });
  assert.equal(boundary.render(), 'child-node');
});
