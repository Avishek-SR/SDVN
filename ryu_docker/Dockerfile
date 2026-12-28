FROM python:3.10-slim

# Install Ryu SDN OpenFlow 1.3 controller with compatible eventlet/setuptools pins
RUN pip install --no-cache-dir \
    "setuptools<68" \
    "wheel<0.42" \
    "eventlet==0.33.3" \
    "ryu==4.34" \
    "oslo.config<9.4" \
    "routes<2.6" \
    "webob<1.9"

EXPOSE 6633 6653 8080

CMD ["ryu-manager", "--ofp-tcp-listen-port", "6653", "--wsapi-port", "8080", "ryu.app.ofctl_rest"]
