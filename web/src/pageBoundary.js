/**
 * Create a React error boundary class without importing React directly so it
 * can be unit-tested in Node without a JSX loader or React dependency.
 */
export function createPageBoundary(BaseComponent, createElement) {
  return class PageBoundary extends BaseComponent {
    constructor(props) {
      super(props);
      this.state = { error: null };
    }

    static getDerivedStateFromError(error) {
      return { error };
    }

    render() {
      if (!this.state.error) return this.props.children;
      const msg = this.state.error.message || String(this.state.error);
      return createElement(
        'div',
        { className: 'error-box' },
        createElement('strong', null, 'This page ran into a problem.'),
        createElement('p', { style: { margin: '6px 0 10px' } }, msg),
        createElement(
          'button',
          { type: 'button', className: 'btn sm', onClick: () => this.setState({ error: null }) },
          'Try again',
        ),
      );
    }
  };
}
